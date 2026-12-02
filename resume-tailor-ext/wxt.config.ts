import { defineConfig } from 'wxt';

export default defineConfig({
  srcDir: '.',
  manifestVersion: 3,
  modules: [],
  manifest: {
    name: 'Resume Tailor',
    description:
      'Tailors your resume to any job posting using a local halogen-flash-server model. No backend.',
    permissions: [
      'storage',
      'alarms',
      'tabs',
      'webNavigation',
      'contextMenus',
      'declarativeNetRequestWithHostAccess',
    ],
    optional_host_permissions: ['http://*/*', 'https://*/*'],
    host_permissions: [
      'http://10.0.0.68:8080/*',
      'https://api.github.com/*',
      'https://raw.githubusercontent.com/*',
    ],
    options_ui: { page: 'options.html', open_in_tab: true },
    content_security_policy: {
      extension_pages:
        "script-src 'self'; object-src 'self'; connect-src 'self' http: https://api.github.com https://raw.githubusercontent.com",
    },
    declarative_net_request: {
      rule_resources: [{ id: 'origin_strip', enabled: true, path: 'dnr-rules.json' }],
    },
    browser_specific_settings: {
      gecko: { id: 'resume-tailor@local.dev', strict_min_version: '121.0' },
    },
  },
  vite: () => ({
    define: { global: 'globalThis' },
  }),
});
