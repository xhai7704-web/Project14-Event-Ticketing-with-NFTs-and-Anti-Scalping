# Project 14 – Event Ticketing with NFTs and Anti-Scalping (DS441-A)

Concert and seminar tickets sold as **NFTs (ERC-721)**. The organizer sets the price and the supply. A ticket can be
resold only at a **price within the maximum**, every resale sends a **royalty back to the organizer**, and at the gate
a ticket is **checked in exactly once**.

Technology: Solidity 0.8.24 · Hardhat · OpenZeppelin 5 · Ganache · ethers.js v6 · MetaMask.

## 1. Requirements → where they are implemented

| Requirement from the brief | Implementation |
|---|---|
| Solidity 0.8.x smart contract, deployed to Ganache with Hardhat | `contracts/EventTicketing.sol`, `scripts/deploy.js`, `hardhat.config.js` (network `ganache`) |
| Organizer sets price and supply | `createEvent(EventParams)` |
| Resale only up to a maximum price | `listForResale` checks `price <= faceValue * maxResaleBps / 10000` (error `PriceAboveCap`) |
| Royalty goes back to the organizer | `buyResale` splits the payment: `royaltyBps` → organizer, the rest → seller (+ `royaltyInfo`, standard EIP-2981) |
| Gate: check-in, no second use | `checkIn(tokenId)`, `used` flag, error `TicketAlreadyUsed` |
| Events for every important state change | `EventCreated, SalesStatusChanged, TicketPurchased, TicketListed, ListingCancelled, TicketResold, TicketCheckedIn, Withdrawn` (+ OpenZeppelin's `Transfer`, `RoleGranted`) |
| Access control | `AccessControl`: `ORGANIZER_ROLE`, `GATE_ROLE`, `DEFAULT_ADMIN_ROLE`; only an event's own organizer can pause its sales |
| Automated tests, at least 3 failure cases | `test/EventTicketing.test.js`: 9 functional tests + **12 failure tests** + 1 gas benchmark = **22 tests** |
| Front end with ethers.js + MetaMask connected to Ganache | `frontend/index.html`, `frontend/app.js` |
| Gas measurement + explain 1 optimization | `scripts/e2e-gas.js` → `docs/gas-report.md`; `contracts/bench/StorageBench.sol`; section 6 of `docs/REPORT.md` |
| Source + README + test results + 4–6 page report + 10 minute demo | this repository, `docs/test-results.txt`, `docs/REPORT.docx` / `.pdf` (English; Vietnamese version: `REPORT_VI.*`), demo script in section 7 of the report |

## 2. Setup (VS Code)

Requirements: **Node.js 20 LTS** (or 18/22), VS Code, MetaMask (browser extension), Ganache (GUI or CLI).

```bash
npm install
```

### Run Ganache

* **Ganache CLI (included in the project):** `npm run ganache` → RPC `http://127.0.0.1:7545`, chain ID `1337`.
* **Ganache GUI:** create a workspace and set *Server → Port 7545*, *Chain ID 1337*.
  If the GUI uses a different port or chain ID, set the environment variables `GANACHE_URL` and `GANACHE_CHAIN_ID` (see `hardhat.config.js`).

### Compile, test, deploy

```bash
npm run compile
npm test                 # 22 tests, run on the in-memory Hardhat network
npm run test:gas         # also prints the hardhat-gas-reporter table -> docs/gas-reporter-output.txt

npm run deploy           # deploy to Ganache, write frontend/contract.json (address + ABI)
npm run seed             # (optional) create 2 sample events + a few tickets
npm run e2e              # full scenario on Ganache + gas measurement -> docs/gas-report.md
```

> The tests use `loadFixture` and time travel (`time.increaseTo`), so they run on the Hardhat network.
> `npm run e2e` runs the same main functions (plus 4 failure cases) directly on Ganache.

### Run the front end

```bash
npm run frontend         # http://127.0.0.1:3000
```

MetaMask configuration (the web page offers to add or switch the network automatically, or do it by hand):

| Field | Value |
|---|---|
| Network name | Ganache Local |
| RPC URL | `http://127.0.0.1:7545` |
| Chain ID | `1337` |
| Currency | ETH |

Import Ganache accounts into MetaMask with their *private keys*. Roles after `npm run deploy`:

| Ganache account | Role |
|---|---|
| #0 | deployer = admin + organizer + gate |
| #1 | gate staff (`GATE_ROLE`) |
| #2, #3… | buyers / resellers |

More roles can be granted in the **Organizer** tab (admin only).

## 3. Troubleshooting

* **`HH502` / compiler download error** (network blocks `binaries.soliditylang.org`): use the bundled JS compiler  
  macOS/Linux: `USE_SOLCJS=1 npx hardhat compile` · PowerShell: `$env:USE_SOLCJS=1; npx hardhat compile` · CMD: `set USE_SOLCJS=1`
* **MetaMask shows a nonce error or a stuck transaction after restarting Ganache:** *Settings → Advanced → Clear activity tab data*.
* **The page says “No contract at the saved address”:** Ganache was reset → run `npm run deploy` again.
* **Ganache CLI prints a `µWS` warning:** harmless, it falls back to the NodeJS implementation.

## 4. Project structure

```
contracts/EventTicketing.sol      main contract (ERC-721 + AccessControl)
contracts/bench/StorageBench.sol  gas optimization benchmark (packed vs unpacked)
test/EventTicketing.test.js       22 tests
scripts/deploy.js | seed.js | e2e-gas.js
frontend/index.html | app.js | ethers.umd.min.js
docs/REPORT.md|.docx|.pdf  test-results.txt  gas-report.md  gas-reporter-output.txt
```

## 5. Anti-scalping rules (summary)

1. Per-wallet ticket limit in the primary sale (`maxPerWallet`).
2. Resale price ≤ `maxResaleBps` × face value.
3. **`transferFrom` / `safeTransferFrom` are blocked.** A ticket changes owner only through `buyTicket` or `buyResale`,
   so nobody can make a secret off-market deal at a high price.
4. A royalty to the organizer on every resale.
5. A checked-in ticket cannot be listed or resold, and nothing can be bought or sold after the event start time.
