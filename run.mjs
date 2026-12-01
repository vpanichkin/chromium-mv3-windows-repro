import { spawn } from 'node:child_process'
import { randomBytes, randomInt } from 'node:crypto'
import { access, appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { constants, cpus, getPriority, release, setPriority, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const chrome = process.env.REPRO_CHROME || join(process.env.ProgramFiles || 'C:/Program Files','Google','Chrome','Application','chrome.exe')
const pairs = Number(process.env.REPRO_PAIRS ?? 3)
const load = Number(process.env.REPRO_LOAD || cpus().length)
const deadline = Number(process.env.REPRO_DEADLINE || 60) * 1000
const grace = Number(process.env.REPRO_GRACE ?? 15) * 1000
const arms = (process.env.REPRO_ARMS ?? 'off,on,control').split(',')
const modes = (process.env.REPRO_MODES ?? 'one-shot,port').split(',')
const startupBoost = process.env.REPRO_STARTUP_BOOST ?? 'default'
const bounds = [[pairs,1,100],[load,0,cpus().length],[deadline,1000,300000],[grace,0,120000]]
if (bounds.some(([value,min,max]) => !Number.isInteger(value) || value < min || value > max) ||
    arms.some(arm => !['default','off','on','control'].includes(arm)) ||
    new Set(arms).size !== arms.length || modes.some(mode => !['one-shot','port'].includes(mode)) ||
    new Set(modes).size !== modes.length || !['default','off','on'].includes(startupBoost)) {
  throw new Error('Invalid repetition, load, deadline, grace, mode or boost configuration')
}
await access(chrome)
let profile
let portFile
const results = join(here, 'results')
await mkdir(results, {recursive:true})
const output = join(results, 'trials-' + new Date().toISOString().replace(/[:.]/g, '-') + '.jsonl')
await writeFile(join(here, 'latest-result.txt'), output + '\n')
const runningFeature = 'ExtensionServiceWorkerVoter'
const startupFeature = 'ServiceWorkerForegroundOnExtensionStartup'

function featureArgs(arm) {
  const runningBoost = arm === 'control' ? 'off' : arm
  const settings = [[runningFeature, runningBoost], [startupFeature, startupBoost]]
  return [['on', 'enable'], ['off', 'disable']].flatMap(([setting, flag]) => {
    const features = settings.filter(([, value]) => value === setting).map(([name]) => name)
    return features.length ? ['--' + flag + '-features=' + features.join(',')] : []
  })
}
const hasExited = p => p.exitCode !== null || p.signalCode !== null
const toDeadline = end => Math.max(0, Math.floor(end - performance.now()))
const epoch = () => performance.timeOrigin + performance.now()
const rounded = n => Number.isFinite(n) ? Math.round(n * 10) / 10 : null
const extensionIds = new Map()

async function waitFor(check, ms, label) {
  const end = performance.now() + ms
  do {
    const value = await check(end)
    if (value) return value
    await delay(Math.min(150, toDeadline(end)))
  } while (toDeadline(end) > 0)
  throw new Error(label + ' deadline')
}

async function connect(url) {
  const ws = new WebSocket(url)
  const pending = new Map()
  let id = 0
  ws.addEventListener('message', event => {
    const msg = JSON.parse(event.data)
    const job = pending.get(msg.id)
    if (!job) return
    pending.delete(msg.id)
    clearTimeout(job.timer)
    if (msg.error) job.reject(new Error(msg.error.message))
    else job.resolve(msg.result)
  })
  ws.addEventListener('close', () => {
    for (const job of pending.values()) {
      clearTimeout(job.timer)
      job.reject(new Error('Chrome debugger disconnected'))
    }
    pending.clear()
  })
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { ws.close(); reject(new Error('Debugger connection deadline')) }, 5000)
    ws.addEventListener('open', () => { clearTimeout(timer); resolve() }, {once: true})
    ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('Debugger connection failed')) }, {once: true})
  })
  return {
    close: () => ws.close(),
    send: (method, params = {}, sessionId, limit = 5000) => new Promise((resolve, reject) => {
      if (limit <= 0) { reject(new Error('Measurement deadline')); return }
      const req = {id: ++id, method, params}
      if (sessionId) req.sessionId = sessionId
      const timer = setTimeout(() => {
        pending.delete(req.id)
        reject(new Error(method + ' deadline'))
      }, limit)
      pending.set(req.id, {resolve, reject, timer})
      try { ws.send(JSON.stringify(req)) } catch (error) {
        clearTimeout(timer)
        pending.delete(req.id)
        reject(error)
      }
    })
  }
}

async function startChrome(arm) {
  await rm(portFile, {force: true})
  const args = ['--user-data-dir=' + profile, '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1', '--no-first-run', '--no-default-browser-check',
    ...featureArgs(arm),
    '--enable-unsafe-extension-debugging', 'about:blank']
  const child = spawn(chrome, args, {stdio: 'ignore'})
  let cdp
  try {
    await new Promise((resolve, reject) => {
      child.once('spawn', resolve)
      child.once('error', reject)
    })
    const address = await waitFor(async () => {
      if (hasExited(child)) throw new Error('Chrome exited. Close any open lab-profile windows before testing.')
      const text = await readFile(portFile, 'utf8').catch(() => '')
      const [port, path] = text.trim().split(/\r?\n/)
      if (/^\d+$/.test(port) && path?.startsWith('/devtools/browser/')) {
        return 'ws://127.0.0.1:' + port + path
      }
    }, 15_000, 'Chrome debugger startup')
    cdp = await connect(address)
    const tab = await cdp.send('Target.createTarget', {url: 'about:blank'})
    const {sessionId} = await cdp.send('Target.attachToTarget', {targetId: tab.targetId, flatten: true})
    const client = (method, params, ms) => cdp.send(method, params, sessionId, ms)
    return {client, cdp, child, args}
  } catch (error) {
    cdp?.close()
    if (!hasExited(child)) child.kill()
    throw error
  }
}

async function stopChrome({cdp, child}) {
  await cdp.send('Browser.close', {}, undefined, 2500).catch(() => {})
  await waitFor(() => hasExited(child), 5000, 'Chrome close').catch(() => child.kill())
  cdp.close()
}

async function evalPage(client, expression, end = performance.now() + 5000) {
  const result = await client('Runtime.evaluate', {expression, returnByValue: true}, Math.min(15000, toDeadline(end)))
  if (result.exceptionDetails) throw new Error('Page evaluation failed')
  return result.result.value
}
async function navigate(client, url, end) {
  const result = await client('Page.navigate', {url}, Math.min(15000, toDeadline(end)))
  if (result.errorText) throw new Error('Navigation failed: ' + result.errorText)
}

async function startObserver({cdp, client}, extension) {
  await navigate(client, 'about:blank', performance.now() + 5000)
  const {targetId} = await cdp.send('Target.createTarget', {url:'about:blank', background:true})
  const {sessionId} = await cdp.send('Target.attachToTarget', {targetId, flatten:true})
  const observe = (method, params, ms) => cdp.send(method, params, sessionId, ms)
  await navigate(observe, 'chrome://serviceworker-internals/', performance.now() + 5000)
  const scope = 'chrome-extension://' + extension + '/'
  // Match only the lab extension registration. These are WebUI controls, not a worker debugger.
  const reg = 'Array.from(document.querySelectorAll(".serviceworker-registration")).find(r => r.querySelector(".serviceworker-scope .value")?.textContent.trim() === ' + JSON.stringify(scope) + ')'
  const get = () => evalPage(observe, '(() => {const r = ' + reg +
    '; const version = [...(r?.querySelectorAll(".serviceworker-version") ?? [])].find(v => v.querySelector(".serviceworker-status .value")?.textContent.trim() === "ACTIVATED");' +
    'if (!version) return null; const value = c => version.querySelector(c)?.textContent.trim();' +
    'return {state:value(".serviceworker-running-status .value"),pid:Number(value(".serviceworker-pid .value")),tid:Number(value(".serviceworker-tid span:last-child")),canStop:!!version.querySelector("[data-command=stop]")};})()')
  const stop = () => evalPage(observe, '(() => {const r = ' + reg +
    '; const b = r?.querySelector("[data-command=stop]"); if (!b) return false; b.click(); return true})()')
  return {get, stop}
}

async function verify({client, cdp}, arm) {
  const {product} = await cdp.send('Browser.getVersion')
  await navigate(client, 'chrome://version/', performance.now() + 8000)
  const actual = await waitFor(async () => {
    const v = await evalPage(client, '({line:document.querySelector("#command_line")?.textContent.trim(), profile:document.querySelector("#profile_path")?.textContent.trim()})')
    return v?.line && v?.profile && v
  }, 5000, 'Chrome launch verification')
  const actualFlags = actual.line.match(/--(?:enable|disable)-features=[^\s"]+/g) ?? []
  const featureFlagVerified = [runningFeature, startupFeature].every(feature => {
    const hasFeature = flag => flag.split('=')[1].split(',').includes(feature)
    const actualSetting = actualFlags.filter(hasFeature).map(flag => flag.split('=')[0]).sort()
    const expectedSetting = featureArgs(arm).filter(hasFeature).map(flag => flag.split('=')[0]).sort()
    return actualSetting.join(',') === expectedSetting.join(',')
  })
  if (actual.profile.toLowerCase() !== join(profile, 'Default').toLowerCase() ||
      !featureFlagVerified ||
      !actual.line.includes('--enable-unsafe-extension-debugging')) throw new Error('Unexpected profile or launch flags')
  return product
}

const requests = new Map()
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (req.method === 'GET' && url.pathname === '/mv3-wakeup-repro' && requests.has(url.searchParams.get('id'))) {
      res.writeHead(200, {'Content-Type':'text/html','Cache-Control':'no-store'}).end(
        '<!doctype html><meta charset=utf-8><title>MV3 wakeup repro</title><p>Loopback-only synthetic message probe.</p>')
    } else if (req.method === 'GET' && url.pathname === '/trigger') {
      const current = requests.get(url.searchParams.get('id'))
      if (!current || current.trigger) { res.writeHead(404).end(); return }
      res.writeHead(200, {'Content-Type':'text/event-stream','Cache-Control':'no-store'})
      res.write(': armed\n\n')
      current.trigger = res
    } else if (req.method === 'POST' && url.pathname === '/result') {
      let body = ''
      for await (const chunk of req) {
        body += chunk
        if (body.length > 16000) { res.writeHead(413).end(); return }
      }
      const data = JSON.parse(body)
      const current = requests.get(data.id)
      if (current && Number.isFinite(data.sendAt)) {
        current.sendAt = data.sendAt
        if (data.phase === 'reply' || data.phase === 'transport-error') current.result ||= data
      }
      res.writeHead(204).end()
    } else res.writeHead(404).end()
  } catch { res.writeHead(400).end() }
})
await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen))
const port = server.address().port

async function armProbe({client}) {
  const id = randomBytes(12).toString('hex')
  const state = {}
  requests.set(id, state)
  const url = new URL('http://127.0.0.1:' + port + '/mv3-wakeup-repro')
  url.search = new URLSearchParams({id})
  try {
    await navigate(client,url.href,performance.now()+15000)
    await waitFor(() => state.trigger, 15000, 'Content script armed')
  } catch (error) { requests.delete(id); state.trigger?.end(); throw error }
  return {
    dispose: () => { requests.delete(id); if (!state.trigger.writableEnded) state.trigger.end() },
    fire: async limit => {
      const begin = epoch()
      state.trigger.end('data: start\n\n')
      // No CDP calls during the timed interval. The content page reports back independently.
      await waitFor(() => state.result, limit, 'Loopback report').catch(() => {})
      const {result,sendAt} = state
      const marks = Object.fromEntries((result?.data?.marks || []).filter(
        entry => Array.isArray(entry) && typeof entry[0] === 'string' && Number.isFinite(entry[1])))
      const elapsed = rounded(result?.replyAt - begin)
      const elapsedFromMessage = rounded(result?.replyAt - sendAt)
      const outcome = result?.phase === 'transport-error' ? 'transport-error' :
        result?.data?.error ? 'worker-exception' :
        result?.phase === 'reply' && elapsed !== null ? (elapsed <= deadline ? 'reply' : 'late-reply') :
        sendAt ? 'no-reply' : 'no-sender'
      return {
        outcome, triggerToReplyMs:elapsed, triggerToSendMs:rounded(sendAt-begin),
        messageToReplyMs:elapsedFromMessage,
        evaluationAfterSendMs:rounded(marks['worker-evaluation']-sendAt),
        listenerAfterSendMs:rounded(marks['listener-entry']-sendAt),
        registrationToFirstCallbackMs:rounded(marks['listener-entry']-marks['listener-registered']),
        connectToPortMessageMs:rounded(marks['port-message-entry']-marks['listener-entry']),
        portRegistrationToMessageMs:rounded(marks['port-message-entry']-marks['port-listener-registered']),
        postToPortMessageMs:rounded(marks['port-message-entry']-result?.postAt),
        wallClockMarks:marks,
        transportError:result?.error || null,
        scriptRegistrationMs:rounded(marks['listener-registered']-marks['worker-evaluation']),
        evaluationToListenerMs:rounded(marks['listener-entry']-marks['worker-evaluation']),
        listenerToReplyIssuedMs:rounded(marks['reply-issued']-(marks['port-message-entry'] ?? marks['listener-entry'])),
        replyIssuedToPageMs:rounded(result?.replyAt-marks['reply-issued']),
        workerError:result?.data?.error || null
      }
    }
  }
}

function busy() {
  return cpus().reduce((a,{times}) => ({
    idle:a.idle + times.idle, total:a.total + Object.values(times).reduce((s,t)=>s+t,0)
  }), {idle:0,total:0})
}
async function loadCpus(arm) {
  const workers = []
  const priority = arm === 'control' ? constants.priority.PRIORITY_LOW : constants.priority.PRIORITY_NORMAL
  try {
    for (let i=0;i<load;i++) {
      // Wait for permission from the parent to burn CPU at the intended process priority.
      const child = spawn(process.execPath, ['-e',
        "process.stdin.once('data',()=>{let a=1;for(;;)a=(a+Math.sqrt(a)%29)%43})"], {stdio:['pipe','ignore','ignore'],windowsHide:true})
      workers.push(child)
      await new Promise((ok,fail) => { child.once('spawn',ok); child.once('error',fail) })
      setPriority(child.pid, priority)
      if (getPriority(child.pid) !== priority) throw new Error('CPU worker priority did not match the assigned arm')
    }
    for (const child of workers) child.stdin.end('start')
    if (workers.length) await delay(700)
    return workers
  } catch (error) {
    for (const child of workers) if (!hasExited(child)) child.kill()
    throw error
  }
}

const out = []
const write = async row => {
  const line = JSON.stringify(row)
  // Some Windows file-transfer tools briefly hold an exclusive lock when collecting progress.
  for (let retry=0; ; retry++) {
    try { await appendFile(output, line+'\n'); break }
    catch (error) {
      if (!['EBUSY','EPERM'].includes(error.code) || retry===19) throw error
      await delay(100*(retry+1))
    }
  }
  console.log(line)
}
let product
async function trial(pair, order, arm, mode) {
  let env
  let workers = []
  let timed
  const row = {pair, order, arm, mode, load, startupBoost,
    featureOverrides:featureArgs(arm), deadlineMs:deadline, graceMs:grace}
  try {
    profile = await mkdtemp(join(tmpdir(), 'mv3-matched-repro-'))
    portFile = join(profile, 'DevToolsActivePort')
    env = await startChrome(arm)
    row.browser = await verify(env, arm)
    if (product && row.browser !== product) throw new Error('Browser version changed during the experiment')
    product = row.browser
    const {id} = await env.cdp.send('Extensions.loadUnpacked', {path: resolve(here,mode)})
    if (!/^[a-p]{32}$/.test(id) || (extensionIds.has(mode) && id !== extensionIds.get(mode))) {
      throw new Error('Standalone extension missing or changed')
    }
    extensionIds.set(mode, id)
    const warmProbe = await armProbe(env)
    const warm = await warmProbe.fire(15000).finally(warmProbe.dispose)
    if (warm.outcome !== 'reply') throw new Error('Warmup did not receive a reply: ' + warm.outcome)
    const observer = await startObserver(env, id)
    timed = await armProbe(env)
    const initial = await waitFor(observer.get, 8000, 'Worker registration')
    if (initial.state !== 'STOPPED') {
      const live = await waitFor(async () => {
        const current = await observer.get()
        return current?.canStop || current?.state === 'STOPPED' ? current : null
      }, 10000, 'Worker stop control')
      if (live.state !== 'STOPPED') row.stoppedByProbe = await observer.stop()
    }
    await waitFor(async () => (await observer.get())?.state === 'STOPPED', 15000, 'Worker STOPPED')
    await env.client('Page.bringToFront')
    if ((await observer.get())?.state !== 'STOPPED') throw new Error('Worker restarted before load')
    row.workerStateBefore = 'STOPPED'
    workers = await loadCpus(arm)
    const first = busy()
    row.measurementStarted = true
    Object.assign(row, await timed.fire(deadline+grace))
    const last = busy()
    row.guestCpuBusyPercent = rounded(100*(1-(last.idle-first.idle)/(last.total-first.total)))
  } catch (error) {
    row.setupError = error.message
  } finally {
    for (const child of workers) if (!hasExited(child)) child.kill()
    timed?.dispose()
    if (env) await stopChrome(env).catch(() => {})
    if (profile) await rm(profile,{recursive:true,force:true,maxRetries:3}).catch(()=>{})
    profile = undefined
    await write(row)
  }
  return row
}

const median = values => {
  const v = [...values].filter(Number.isFinite).sort((a,b)=>a-b)
  if (!v.length) return null
  return rounded((v[Math.floor((v.length-1)/2)]+v[Math.floor(v.length/2)])/2)
}
try {
  await write({configuration:{platform:process.platform, osRelease:release(),
    windowsBuild:process.env.REPRO_WINDOWS_BUILD || null, nodeArch:process.arch, nodeVersion:process.version,
    logicalCpus:cpus().length, modes, pairs, arms, load, startupBoost, deadlineMs:deadline, graceMs:grace}})
  const conditions = modes.flatMap(mode => arms.map(arm => ({mode,arm})))
  for (let pair=1;pair<=pairs;pair++) {
    const order = conditions.filter(({arm}) => arm !== 'control' || pair === 1)
    for (let i=order.length-1;i>0;i--) {
      const j = randomInt(i+1);
      [order[i],order[j]] = [order[j],order[i]]
    }
    for (const [index,{mode,arm}] of order.entries()) out.push(await trial(pair,index+1,arm,mode))
  }
  const summary = conditions.map(({mode,arm}) => {
    const rows = out.filter(r => r.arm===arm && r.mode===mode)
    const ok = rows.filter(r => r.outcome==='reply')
    return {mode, arm, trials:rows.length, byDeadline:ok.length, late:rows.filter(r=>r.outcome==='late-reply').length,
      noReply:rows.filter(r=>r.outcome==='no-reply').length, errors:rows.filter(r=>r.setupError ||
        ['no-sender','probe-error','transport-error','worker-exception'].includes(r.outcome)).length,
      medianTriggerToReplyMs:median(ok.map(r=>r.triggerToReplyMs)),
      medianRegistrationToFirstCallbackMs:median(ok.map(r=>r.registrationToFirstCallbackMs)),
      medianListenerToReplyIssuedMs:median(ok.map(r=>r.listenerToReplyIssuedMs))}
  })
  await write({summary})
  if (out.some(r=>r.setupError || !['reply','late-reply','no-reply'].includes(r.outcome))) process.exitCode=1
} finally {
  server.closeAllConnections()
  server.close()
}
