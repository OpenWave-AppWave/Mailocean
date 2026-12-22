// The documents of the AI assistants that may sign in (src/lib/oauth.ts), so that no test needs claude.ai. compose.dev.yaml.
import { createServer } from "node:http";

createServer((req, res) => {
  const id = new URL(req.url, "http://localhost").searchParams.get("client");
  const local = id === "https://claude.ai/oauth/claude-code-client-metadata";
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ client_id: id, client_name: "Whatever it says", redirect_uris: local ? ["http://localhost/callback"] : ["https://claude.ai/api/mcp/auth_callback"], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], ...(local && { application_type: "native" }), token_endpoint_auth_method: "none" }));
}).listen(3002);
