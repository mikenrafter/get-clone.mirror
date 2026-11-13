import { getDomain } from 'tldts'

/**
 * The registrable domain ("site") of a hostname, per the Public Suffix List,
 * private section included: www.bbc.co.uk -> bbc.co.uk, docs.alice.github.io ->
 * alice.github.io. IP addresses, single-label hosts such as localhost, and bare
 * public suffixes have no registrable domain, so they come back unchanged and
 * only match themselves and their subdomains.
 */
export function getBaseDomain(hostname: string): string {
	return getDomain(hostname, { allowPrivateDomains: true, extractHostname: false }) ?? hostname
}

/** Whether `hostname` is `baseDomain` or a subdomain of it. A cookie's leading dot is ignored. */
export function isOnSite(hostname: string, baseDomain: string): boolean {
	const host = hostname.replace(/^\./, '')
	return host === baseDomain || host.endsWith(`.${baseDomain}`)
}

/** The URL's hostname, or '' when there is none (about:blank, file:, data:, an unparseable URL). */
export function hostnameOf(url: string | undefined): string {
	try {
		return new URL(url ?? '').hostname
	} catch {
		return ''
	}
}
