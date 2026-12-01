const parameters = new URLSearchParams(location.search)
const id = parameters.get('id')
if (location.pathname === '/mv3-wakeup-repro' && /^[a-f0-9]{24}$/.test(id || '')) {
  const at = () => performance.timeOrigin + performance.now()
  const signal = new EventSource('/trigger?id=' + id)
  signal.addEventListener('message', () => {
    signal.close()
    const sendAt = at()
    const publish = async data => {
      await fetch('/result', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({id, sendAt, ...data})
      })
    }
    try {
      const reply = chrome.runtime.sendMessage({
        type: 'mv3-wakeup-repro', id
      })
      // Record that the sender ran even if the background never replies.
      void publish({phase:'sent'}).catch(() => {})
      void reply.then(
        data => publish({phase:'reply', replyAt:at(), data}),
        () => publish({phase:'transport-error', replyAt:at()})
      ).catch(() => {})
    } catch {
      void publish({phase:'transport-error', replyAt:at()}).catch(() => {})
    }
  }, {once:true})
}
