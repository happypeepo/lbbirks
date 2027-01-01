type PageView = { type: string; url: string }

/** An invite link has its room code in the query, which is nobody else's business. */
export const withoutInvite = (view: PageView): PageView => ({ ...view, url: view.url.split(/[?#]/)[0] })

/** Vercel Web Analytics: anonymous page views, no cookies. */
export function countVisits() {
  const queue: unknown[][] = []
  // Vercel's script picks these two up when it loads.
  Object.assign(window, { vaq: queue, va: (...call: unknown[]) => void queue.push(call) })
  queue.push(['beforeSend', withoutInvite])
  const script = document.createElement('script')
  script.src = '/_vercel/insights/script.js'
  script.defer = true
  document.head.append(script)
}
