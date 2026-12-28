# Computer Use acknowledgements

Inf's integration and the Inf Browser Bridge are independent work. The names
below identify the relevant projects and standards. They do not imply endorsement.

## Reference design

[Desktop & Browser Agent for bb](https://github.com/qwadrox/bb-plugin-desktop-browser-agent/tree/8111f14c8cfe393b7873149fd147752fe101d00d)
informed the per-computer setup, provider preference, tool selection and optional
browser connection. See its [reference](https://github.com/qwadrox/bb-plugin-desktop-browser-agent/blob/8111f14c8cfe393b7873149fd147752fe101d00d/docs/REFERENCE.md)
and [notices](https://github.com/qwadrox/bb-plugin-desktop-browser-agent/blob/8111f14c8cfe393b7873149fd147752fe101d00d/NOTICE.md).

Copyright (c) 2026 Juan Bermudez and bb-plugin-cua-driver contributors.
Copyright (c) 2026 Boros Máté. The full [MIT license](LICENSE.reference)
is included for attribution. Inf supplies its own extension, permissions,
protocol, UI and Rust runtime. It does not redistribute the reference
extension, icons or installer scripts.

## Cua Driver

[Cua Driver 0.87.0](https://github.com/trycua/cua/releases/tag/cua-driver-rs-v0.87.0)
is developed by Cua AI, Inc. Copyright (c) 2025 Cua AI, Inc.
See the [MIT license](https://github.com/trycua/cua/blob/58fd2cf726de3cfae1cba29e0498a2fd97b2bdd1/LICENSE.md)
and [source](https://github.com/trycua/cua/tree/58fd2cf726de3cfae1cba29e0498a2fd97b2bdd1/libs/cua-driver/rust).
Inf downloads a CLI archive only after an explicit installation request.
The private copy includes the exact `LICENSE` and `THIRD_PARTY_NOTICES.md`
from that archive. No driver binary is distributed in this tree.

The existing provider bridge and its upstream host modules are covered by
[the bridge's notice](../providers/bridge/LICENSE.bb).
