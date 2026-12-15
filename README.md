# BrownFi Interface

An open source interface for BrownFi — a novel primitive AMM protocol for decentralized exchange with high capital efficiency.

- Website: [brownfi.io](https://brownfi.io/)
- Twitter: [x.com/BrownFiAMM](https://x.com/BrownFiAMM)
- Telegram: [t.me/brownfiammcommunity](https://t.me/brownfiammcommunity)
- Blog: [paragraph.com/@brownfi-amm](https://paragraph.com/@brownfi-amm)

## Getting Started

### Prerequisites

- Node.js >= 18
- npm >= 9

### Install Dependencies

```bash
npm install
```

### Configure Environment

Copy the example environment file:

```bash
cp .env.example .env
```

Environment variables:

| Variable | Description | Example |
|----------|-------------|---------|
| `VITE_API_URL` | BrownFi API endpoint | `https://api.brownfi.io` |
| `VITE_ENVIRONMENT` | App environment (`mainnet`, `beta`, `testnet`) | `beta` |
| `VITE_WALLETCONNECT_PROJECT_ID` | WalletConnect project ID | `your_project_id` |
| `VITE_KYBERSWAP_ZAP_API_URL` | KyberSwap Zap API for single-token liquidity | `https://zap-api.kyberswap.com` |

### Run Development Server

```bash
npm run dev
```

### Build for Production

```bash
npm run build
```

### Run Tests

```bash
npm run test
```

### BrownFi V4 end-to-end (OP Mainnet fork)

V4 (OP Mainnet, beta only) has an opt-in end-to-end test that never touches real
OP Mainnet state. It creates the private WETH/USDC pool as the curator, then runs
the app's own SDK modules (`src/lib/sdk/v4`) through discover → quote → swap exact
in / exact out → preview + add liquidity → claim fees → remove liquidity, checking
every balance change. Signed Pyth prices come from the BE proxy.

```bash
# On an Anvil fork (needs Foundry). --keep leaves the fork up for the dev server
# and prints how to point the app and a wallet at it.
node scripts/v4-fork.mjs [--keep] [--rpc https://mainnet.optimism.io] [--port 8547]

# Without a local node: the same flow through eth_simulateV1 on a real OP RPC,
# pinned to one block. Nothing is broadcast.
V4_SIM=1 npx vitest run src/lib/sdk/v4/__tests__/fork.e2e.test.ts --reporter=verbose --silent=false
```

To click through the app against a running fork, start the dev server with
`VITE_RPC_OVERRIDE_CHAIN=10 VITE_RPC_OVERRIDE_URL=http://127.0.0.1:8547 npm run dev`.
The override is read by the dev server only — production builds ignore it — and
must not be written to `.env`.

### Lint

```bash
npm run lint
```

## Tech Stack

- **Framework**: React 18 + TypeScript
- **Build Tool**: Vite
- **Styling**: Tailwind CSS + styled-components
- **Web3**: wagmi + viem + RainbowKit
- **State**: Redux Toolkit + React Query
- **AMM SDK**: `@brownfi/sdk` (local TypeScript source at `src/lib/sdk/`)

## Supported Chains

- Berachain
- Arbitrum
- Base
- Linea
- HyperEVM
- And more

## License

[GPL-3.0-or-later](./LICENSE)
