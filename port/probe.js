const id = new URLSearchParams(location.search).get('id')
if (location.pathname === '/mv3-wakeup-repro' && /^[a-f0-9]{24}$/.test(id || '')) {
  const at = () => performance.timeOrigin + performance.now()
  const signal = new EventSource('/trigger?id=' + id)
  signal.addEventListener('message', () => {
    signal.close()
    const sendAt = at()
    let postAt
    let complete = false
    const publish = async (phase, extra = {}) => {
      await fetch('/result', {
        method: 'POST',
        headers: {'Content-Type':'application/json'},
        body: JSON.stringify({id, sendAt, postAt, phase, ...extra})
      })
    }
    try {
      const port = chrome.runtime.connect({name:'mv3-port-repro:' + id})
      port.onMessage.addListener(data => {
        if (complete || data?.id !== id) return
        const replyAt = at()
        complete = true
        port.disconnect()
        void publish('reply', {replyAt, data}).catch(() => {})
      })
      port.onDisconnect.addListener(() => {
        const error = chrome.runtime.lastError?.message
        if (!complete) void publish('transport-error', {replyAt:at(), error}).catch(() => {})
      })
      postAt = at()
      port.postMessage({type:'ping', id})
      void publish('sent').catch(() => {})
    } catch (error) {
      complete = true
      void publish('transport-error', {replyAt:at(), error:String(error)}).catch(() => {})
    }
  }, {once:true})
}
