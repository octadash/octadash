// Bundles the CLI into one file with its YAML parser inside, so `npx octadash`
// installs nothing else.
import { build } from 'esbuild'

await build({
  entryPoints: ['src/cli.ts'],
  outfile: 'dist/cli.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  // The YAML parser is CommonJS and requires Node's own modules.
  banner: {
    js: "#!/usr/bin/env node\nimport { createRequire } from 'node:module'\nconst require = createRequire(import.meta.url)",
  },
  minify: true,
  legalComments: 'none',
})
