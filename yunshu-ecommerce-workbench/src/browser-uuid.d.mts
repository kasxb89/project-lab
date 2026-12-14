/** Install a CSPRNG-backed UUID v4 fallback for browsers on LAN HTTP. */
export function installBrowserUuid(cryptoApi?: Pick<Crypto, 'getRandomValues'> & Partial<Pick<Crypto, 'randomUUID'>>): Pick<Crypto, 'getRandomValues' | 'randomUUID'>;
