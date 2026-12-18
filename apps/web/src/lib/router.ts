import { useEffect, useState } from 'react'

export type Route =
  | { name: 'flow' }
  | { name: 'ledger' }
  | { name: 'ledger-detail'; id: string }
  | { name: 'grade'; id: string }
  | { name: 'review' }
  | { name: 'feynman'; id: string }
  | { name: 'copy'; id: string }
  | { name: 'bank' }

/** hash 路由：#/flow、#/ledger、#/ledger/:id、#/grade/:id、#/review、#/feynman/:id、#/copy/:id、#/bank */
export function parseHash(hash: string): Route {
  const raw = (hash || '').replace(/^#\/?/, '').replace(/\/+$/, '')
  const parts = raw.split('/').filter(Boolean)
  if (!parts.length) return { name: 'flow' }
  switch (parts[0]) {
    case 'ledger':
      return parts[1] ? { name: 'ledger-detail', id: parts[1] } : { name: 'ledger' }
    case 'grade':
      return parts[1] ? { name: 'grade', id: parts[1] } : { name: 'ledger' }
    case 'review':
      return { name: 'review' }
    case 'feynman':
      return parts[1] ? { name: 'feynman', id: parts[1] } : { name: 'ledger' }
    case 'copy':
      return parts[1] ? { name: 'copy', id: parts[1] } : { name: 'ledger' }
    case 'bank':
      return { name: 'bank' }
    default:
      return { name: 'flow' }
  }
}

export function navigate(path: string, opts: { replace?: boolean; silent?: boolean } = {}) {
  const target = path.startsWith('#') ? path : `#${path.startsWith('/') ? path : `/${path}`}`
  if (opts.replace || opts.silent) {
    history.replaceState(null, '', target)
    if (!opts.silent) window.dispatchEvent(new HashChangeEvent('hashchange'))
    return
  }
  if (location.hash !== target) location.hash = target
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseHash(location.hash))
  useEffect(() => {
    const onChange = () => setRoute(parseHash(location.hash))
    window.addEventListener('hashchange', onChange)
    return () => window.removeEventListener('hashchange', onChange)
  }, [])
  return route
}
