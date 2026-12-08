# Project 14 – Event Ticketing with NFTs and Anti-Scalping (DS441-A)

Bán vé hòa nhạc / hội thảo dưới dạng **NFT (ERC-721)**. Nhà tổ chức đặt giá và số lượng vé; vé chỉ được bán lại
với **giá không vượt trần**, mỗi lần bán lại **một phần tiền (royalty) quay về nhà tổ chức**; tại cổng vé được
**check-in một lần duy nhất**.

Công nghệ: Solidity 0.8.24 · Hardhat · OpenZeppelin 5 · Ganache · ethers.js v6 · MetaMask.

## 1. Yêu cầu → nơi thực hiện

| Yêu cầu của đề | Thực hiện |
|---|---|
| Smart contract Solidity 0.8.x, deploy lên Ganache bằng Hardhat | `contracts/EventTicketing.sol`, `scripts/deploy.js`, `hardhat.config.js` (network `ganache`) |
| Organizer đặt giá + số lượng | `createEvent(EventParams)` |
| Bán lại chỉ tới giá tối đa | `listForResale` kiểm tra `price <= faceValue * maxResaleBps / 10000` (lỗi `PriceAboveCap`) |
| Royalty về organizer | `buyResale` chia tiền: `royaltyBps` → organizer, phần còn lại → người bán (+ `royaltyInfo` chuẩn EIP-2981) |
| Cổng: check-in, không dùng 2 lần | `checkIn(tokenId)`, cờ `used`, lỗi `TicketAlreadyUsed` |
| Events cho mọi thay đổi trạng thái | `EventCreated, SalesStatusChanged, TicketPurchased, TicketListed, ListingCancelled, TicketResold, TicketCheckedIn, Withdrawn` (+ `Transfer`, `RoleGranted` của OZ) |
| Access control | `AccessControl`: `ORGANIZER_ROLE`, `GATE_ROLE`, `DEFAULT_ADMIN_ROLE`; chỉ organizer của sự kiện mới tạm dừng bán |
| Test tự động ≥ 3 trường hợp lỗi | `test/EventTicketing.test.js`: 9 test chức năng + **12 test lỗi** + 1 benchmark gas = **22 test** |
| Front-end ethers.js + MetaMask nối Ganache | `frontend/index.html`, `frontend/app.js` |
| Đo gas + giải thích 1 tối ưu | `scripts/e2e-gas.js` → `docs/gas-report.md`; `contracts/bench/StorageBench.sol`; mục 6 của `docs/REPORT.md` |
| Source + README + test results + report 4–6 trang + demo 10 phút | repo này, `docs/test-results.txt`, `docs/REPORT.docx` / `.pdf`, kịch bản demo ở mục 7 của report |

## 2. Cài đặt (VS Code)

Yêu cầu: **Node.js 20 LTS** (hoặc 18/22), VS Code, MetaMask (extension trình duyệt), Ganache (GUI hoặc CLI).

```bash
npm install
```

### Chạy Ganache

* **Ganache CLI (có sẵn trong dự án):** `npm run ganache` → RPC `http://127.0.0.1:7545`, chain ID `1337`.
* **Ganache GUI:** tạo workspace, đặt *Server → Port 7545*, *Chain ID 1337*.
  Nếu GUI dùng cổng/chain khác: đặt biến môi trường `GANACHE_URL` và `GANACHE_CHAIN_ID` (xem `hardhat.config.js`).

### Biên dịch, test, deploy

```bash
npm run compile
npm test                 # 22 test chạy trên mạng Hardhat trong bộ nhớ
npm run test:gas         # kèm bảng gas của hardhat-gas-reporter -> docs/gas-reporter-output.txt

npm run deploy           # deploy lên Ganache, ghi frontend/contract.json (địa chỉ + ABI)
npm run seed             # (tuỳ chọn) tạo 2 sự kiện mẫu + vài vé
npm run e2e              # kịch bản đầy đủ trên Ganache + đo gas -> docs/gas-report.md
```

> Test dùng `loadFixture` và tua thời gian (`time.increaseTo`) nên chạy trên mạng Hardhat; `npm run e2e`
> chạy cùng các chức năng chính (kèm 4 trường hợp lỗi) trực tiếp trên Ganache.

### Chạy front-end

```bash
npm run frontend         # http://127.0.0.1:3000
```

Cấu hình MetaMask (trang web sẽ tự đề nghị thêm/chuyển mạng, hoặc làm tay):

| Trường | Giá trị |
|---|---|
| Network name | Ganache Local |
| RPC URL | `http://127.0.0.1:7545` |
| Chain ID | `1337` |
| Currency | ETH |

Import tài khoản Ganache vào MetaMask bằng *private key*. Vai trò sau khi `npm run deploy`:

| Tài khoản Ganache | Vai trò |
|---|---|
| #0 | deployer = admin + organizer + gate |
| #1 | gate staff (`GATE_ROLE`) |
| #2, #3… | người mua / người bán lại |

Có thể cấp thêm vai trò trong tab **Organizer** (chỉ admin).

## 3. Sự cố thường gặp

* **`HH502`/lỗi tải compiler** (mạng chặn `binaries.soliditylang.org`): dùng compiler JS đi kèm  
  macOS/Linux: `USE_SOLCJS=1 npx hardhat compile` · PowerShell: `$env:USE_SOLCJS=1; npx hardhat compile` · CMD: `set USE_SOLCJS=1`
* **MetaMask báo nonce/giao dịch kẹt sau khi khởi động lại Ganache:** *Settings → Advanced → Clear activity tab data*.
* **Trang báo “No contract at the saved address”:** Ganache đã reset → chạy lại `npm run deploy`.
* **Ganache CLI cảnh báo `µWS`:** vô hại, tự dùng bản NodeJS thay thế.

## 4. Cấu trúc thư mục

```
contracts/EventTicketing.sol      hợp đồng chính (ERC-721 + AccessControl)
contracts/bench/StorageBench.sol  benchmark tối ưu gas (packed vs unpacked)
test/EventTicketing.test.js       22 test
scripts/deploy.js | seed.js | e2e-gas.js
frontend/index.html | app.js | ethers.umd.min.js
docs/REPORT.md|.docx|.pdf  test-results.txt  gas-report.md  gas-reporter-output.txt
```

## 5. Quy tắc chống đầu cơ vé (tóm tắt)

1. Giới hạn số vé / ví khi bán sơ cấp (`maxPerWallet`).
2. Giá bán lại ≤ `maxResaleBps` × giá gốc.
3. **Chặn `transferFrom` / `safeTransferFrom`** – vé chỉ đổi chủ qua `buyTicket` hoặc `buyResale`, nên không thể
   “bán chui” ngoài sàn với giá cao.
4. Royalty cho nhà tổ chức trên mỗi lần bán lại.
5. Vé đã check-in không thể niêm yết/bán lại; sau giờ bắt đầu sự kiện, không mua bán được nữa.
