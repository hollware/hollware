import { defineWranglerConfig } from 'wrangler/experimental-config'

export default defineWranglerConfig({
  sendMetrics: false,
  alias: {
    '@modelcontextprotocol/server/_shims': '@hollware/server/mcp-shims',
    '@opentelemetry/api': '@hollware/server/otel-shims',
    'character-entities': '@hollware/server/entity-shims',
    'uc.micro': '@hollware/server/unicode-shims',
  },
})
