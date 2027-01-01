# Architecture

Rust is the shared runtime for plugins. Only implement general-purpose capabilities in Rust, available to any plugin through the same documented API and permission checks.

Keep integration logic in the owning TypeScript plugin. This includes service URLs, authentication flows, protocol adapters, provider rules, setup, and UI. Do not add a plugin-specific command, permission, endpoint, or branch on a plugin ID to the Rust runtime.

Use the existing plugin SDK first. If a capability is missing, design a reusable runtime primitive, expose it through the SDK, and keep the service-specific behavior in TypeScript.
