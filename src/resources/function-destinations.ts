import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 1331;

export const resource: Resource = {
  name: "function-destinations",
  aliases: ["function-destination"],
  path: "destinations",
  verbs: ["create"],
  key: "path",
  orgBody: true,
  why: {
    list: "use `destinations list`: function destinations are listed with the others",
    get: "use `destinations get <id>`",
    update: "use `destinations update <id>`",
    delete: "use `destinations delete <id>`",
  },
  note:
    "create --file fn.json makes a destination whose request your JavaScript builds (catalog id custom.function): " +
    '{"catalogId":"custom.function","name":"orders","consentPurpose":"analytics","config":{"API_KEY":"..."},' +
    '"function":{"source":"function request(e,c){return {method:\'POST\',url:\'https://api.vendor.example/in\',' +
    "headers:{authorization:'Bearer {{ secret.API_KEY }}'},body:e}}\",\"allowedHosts\":[\"api.vendor.example\"]},\"transformation\":\"optional-name\"}. " +
    "Secrets are written {{ secret.NAME }}; the function never sees them. Try the code with `destination-function-preview create` first.",
};
