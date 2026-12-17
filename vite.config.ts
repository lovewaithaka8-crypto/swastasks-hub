import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  const pkgVer =
    process.env.npm_package_version && process.env.npm_package_version !== '0.0.0'
      ? process.env.npm_package_version
      : '1.0.0';
  const buildStamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  const buildVersion = process.env.VERCEL_GIT_COMMIT_SHA
    ? `${pkgVer}+${process.env.VERCEL_GIT_COMMIT_SHA.slice(0, 12)}`
    : `${pkgVer}+${buildStamp}`;
  const builtAt = new Date().toISOString();
  const commitSha = process.env.VERCEL_GIT_COMMIT_SHA || null;
  const branch = process.env.VERCEL_GIT_COMMIT_REF || process.env.GITHUB_REF_NAME || 'main';
  const versionPayload = {
    version: buildVersion,
    builtAt,
    commitSha,
    branch,
  };

  return {
    define: {
      __SWAS_BUILD_VERSION__: JSON.stringify(buildVersion),
    },
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
          if (fs.existsSync(distDir)) {
            fs.writeFileSync(
              path.resolve(distDir, 'version.json'),
              JSON.stringify(versionPayload, null, 2),
              'utf8'
            );
          }
          const serverDir = path.resolve(__dirname, 'server');
          if (fs.existsSync(serverDir)) {
            fs.writeFileSync(
              path.resolve(serverDir, 'generated-version.json'),
              JSON.stringify(versionPayload, null, 2),
              'utf8'
            );
            fs.writeFileSync(
              path.resolve(serverDir, 'generated-version.ts'),
              `export const GENERATED_VERSION = {\n  version: ${JSON.stringify(buildVersion)},\n  builtAt: ${JSON.stringify(builtAt)},\n  commitSha: ${JSON.stringify(commitSha)} as string | null,\n  branch: ${JSON.stringify(branch)},\n};\n`,
              'utf8'
            );
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    build: {
      target: 'es2020',
      chunkSizeWarningLimit: 900,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('/src/data/policies.ts')) {
              return 'data-policies';
            }
            if (id.includes('node_modules/firebase/')) {
              return 'vendor-firebase';
            }
            if (id.includes('node_modules/react/') || id.includes('node_modules/react-dom/')) {
              return 'vendor-react';
            }
            if (id.includes('node_modules/lucide-react/')) {
              return 'vendor-icons';
            }
            return undefined;
          },
        },
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
