const at = () => performance.timeOrigin + performance.now()
const evaluatedAt = at()

chrome.runtime.onConnect.addListener(port => {
  const connectedAt = at()
  const url = new URL(port.sender?.url || 'about:blank')
  const id = url.searchParams.get('id')
  if (url.hostname !== '127.0.0.1' || url.pathname !== '/mv3-wakeup-repro' ||
    !/^[a-f0-9]{24}$/.test(id || '') || port.name !== 'mv3-port-repro:' + id) return

  port.onMessage.addListener(message => {
    const messageAt = at()
    if (message?.type !== 'ping' || message.id !== id) return
    port.postMessage({id, marks: [
      ['worker-evaluation', evaluatedAt],
      ['listener-registered', registeredAt],
      ['listener-entry', connectedAt],
      ['port-listener-registered', portRegisteredAt],
      ['port-message-entry', messageAt],
      ['reply-issued', at()]
    ]})
  })
  const portRegisteredAt = at()
})

const registeredAt = at()
