import { defineConfig } from 'vite';
export default defineConfig({
  server: {
    host: '127.0.0.1', port: 5173, strictPort: true, proxy: { '/api': 'http://127.0.0.1:4174' },
    fs: {
      // Setting deny replaces Vite's defaults; retain all four default rules.
      deny: [
        '.env', '.env.*', '*.{crt,pem}', '**/.git/**',
        '**/.data/**',
        '**/*.{key,p8,p12,pfx}', '**/id_{rsa,ecdsa,ed25519}',
        '**/{service-token,service-token.*,token,tokens,*.token,*.tokens,*-token,*_token}',
        '**/*[Tt]oken*.{json,txt,log}',
        // Acceptance reports, test helpers and owner-only artifacts are local
        // development files. They must never become customer product routes.
        '**/{verification,outputs,output,research,docs,server,scripts,backend,skills}/**',
        '**/{test,tests,__tests__,fixtures}/**', '**/*.test.{ts,tsx,mjs,js,cjs}',
        '**/public/demo/**',
      ],
    },
  },
});
