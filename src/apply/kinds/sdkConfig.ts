import { type Adapter, perProperty } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 230;

// WEB-14: the SDK remote config document per property.
export const kind = {
  ...perProperty("sdk-config", "SDK remote config API (WEB-14)", {
    read: (doc) => (doc.updatedAt ? ((doc.config as Record<string, unknown>) ?? {}) : null),
  }),
  // the proxy endpoint is a host of one environment
  envSpecific: ["endpoint"],
} satisfies Adapter;

/** JSON Schema of the `sdkConfig` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "The SDK remote config document of one property (WEB-14): PUT /sdk-config?propertyId= replaces it. Prod properties need --confirm-env prod.",
  items: {
    type: "object",
    anyOf: [
      {
        required: ["property"],
      },
      {
        required: ["propertyId"],
      },
    ],
    additionalProperties: false,
    properties: {
      property: {
        $ref: "#/$defs/propertyRef",
      },
      propertyId: {
        type: "string",
        format: "uuid",
      },
      enabled: {
        type: "boolean",
        description: "Kill switch (WEB-15).",
      },
      disabledEvents: {
        type: "array",
        items: {
          type: "string",
          minLength: 1,
        },
      },
      disabledSdkVersions: {
        type: "array",
        items: {
          type: "string",
        },
      },
      sdkVersions: {
        type: "object",
        description:
          "Version guidance per SDK name (DX-56), for example bivrotha-js: minSupported and recommended versions and a message. The platform defaults apply to every name not set here.",
        maxProperties: 40,
        propertyNames: {
          pattern: "^[a-z][a-z0-9._-]{0,63}$",
        },
        additionalProperties: {
          type: "object",
          additionalProperties: false,
          properties: {
            minSupported: {
              type: "string",
              pattern: "^\\d+\\.\\d+\\.\\d+(-[0-9A-Za-z.-]+)?$",
            },
            recommended: {
              type: "string",
              pattern: "^\\d+\\.\\d+\\.\\d+(-[0-9A-Za-z.-]+)?$",
            },
            message: {
              type: "string",
              maxLength: 200,
            },
          },
        },
      },
      allowEvents: {
        type: "array",
        items: {
          type: "string",
          minLength: 1,
        },
      },
      denyEvents: {
        type: "array",
        items: {
          type: "string",
          minLength: 1,
        },
      },
      sampling: {
        type: "object",
        additionalProperties: false,
        properties: {
          default: {
            type: "number",
            minimum: 0,
            maximum: 1,
          },
          events: {
            type: "object",
            additionalProperties: {
              type: "number",
              minimum: 0,
              maximum: 1,
            },
          },
        },
      },
      redact: {
        type: "array",
        items: {
          type: "string",
        },
      },
      batch: {
        type: "object",
        additionalProperties: false,
        properties: {
          size: {
            type: "integer",
            minimum: 1,
            maximum: 100,
          },
          intervalMs: {
            type: "integer",
            minimum: 0,
            maximum: 60000,
          },
        },
      },
      endpoint: {
        type: "string",
        format: "uri",
        pattern: "^https://",
      },
      autocapture: {
        type: "object",
        additionalProperties: false,
        properties: {
          pageView: {
            type: "boolean",
          },
          click: {
            type: "boolean",
          },
          form: {
            type: "boolean",
          },
          scroll: {
            type: "boolean",
          },
          allow: {
            type: "array",
            items: {
              type: "string",
            },
          },
          deny: {
            type: "array",
            items: {
              type: "string",
            },
          },
        },
      },
      plugins: {
        type: "array",
        items: {
          type: "string",
        },
      },
      purposes: {
        type: "object",
        description: "Event glob -> purpose (any CON-1 spelling).",
        additionalProperties: {
          $ref: "#/$defs/purpose",
        },
      },
      slots: {
        $ref: "#/$defs/json",
      },
      pollMs: {
        type: "integer",
        minimum: 0,
        maximum: 3600000,
      },
      sdk: {
        $ref: "#/$defs/json",
      },
    },
  },
};
