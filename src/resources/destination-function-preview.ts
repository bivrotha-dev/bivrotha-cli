import { functionBody } from "../function-flags.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 1330;

export const resource: Resource = {
  name: "destination-function-preview",
  aliases: ["function-preview"],
  path: "destinations/functions/preview",
  verbs: ["create"],
  key: "path",
  orgBody: true,
  why: {
    list: "a preview is computed on request and not stored",
    get: "a preview is computed on request and not stored",
    update: "a preview is computed on request and not stored",
    delete: "a preview is computed on request and not stored",
  },
  flagBody: functionBody,
  note:
    "create -f function.js --allowed-host api.vendor.example [--data '{\"event\":{\"name\":\"order_completed\"}}']: the same without a body file. " +
    "create --file preview.json runs destination function code on a sample event and shows the request it builds, secrets " +
    'masked, or why nothing would be sent. Body: {"function":{"source":"function request(e,c){...}","allowedHosts":["api.vendor.example"]},' +
    '"event":{"name":"order_completed","attributes":{...}},"config":{"API_KEY":"x"}}. A source that does not compile is a 400 with line and column. ' +
    "Nothing is saved, sent or logged.",
};
