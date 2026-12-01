const at = () => performance.timeOrigin + performance.now()
const evaluatedAt = at()

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  const enteredAt = at()
  const url = new URL(sender.url || 'about:blank')
  if (url.hostname !== '127.0.0.1' || url.pathname !== '/mv3-wakeup-repro' ||
    message?.type !== 'mv3-wakeup-repro' || !/^[a-f0-9]{24}$/.test(message.id) ||
    url.searchParams.get('id') !== message.id) return

  respond({marks: [
    ['worker-evaluation', evaluatedAt],
    ['listener-registered', registeredAt],
    ['listener-entry', enteredAt],
    ['reply-issued', at()]
  ]})
})

const registeredAt = at()
