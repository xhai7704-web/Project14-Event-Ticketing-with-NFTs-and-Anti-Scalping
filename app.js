"use strict";
/* Gatepass front end: plain JS + ethers v6 + MetaMask, talking to the contract on Ganache. */

const NETWORK = { chainName: "Ganache Local", rpcUrl: "http://127.0.0.1:7545", symbol: "ETH" };
const ROLE = { admin: ethers.ZeroHash, organizer: ethers.id("ORGANIZER_ROLE"), gate: ethers.id("GATE_ROLE") };
const TABS = [
  ["events", "Events"], ["mine", "My tickets"], ["market", "Resale market"],
  ["gate", "Gate check-in"], ["organizer", "Organizer"], ["activity", "On-chain activity"],
];
const ERR = {
  WrongPayment: "Wrong payment amount. Send exactly the listed price.",
  SoldOut: "This event is sold out.",
  WalletLimitReached: "You reached the purchase limit per wallet for this event.",
  SalesClosed: "The organizer paused ticket sales.",
  EventAlreadyStarted: "The event has already started.",
  PriceAboveCap: "That price is above the maximum resale price.",
  InvalidPrice: "Enter a price greater than zero.",
  NotTicketOwner: "You do not own this ticket.",
  NotListed: "This ticket is not listed for resale.",
  CannotBuyOwnTicket: "You cannot buy your own ticket.",
  TicketAlreadyUsed: "This ticket was already used.",
  NotGateStaff: "Only gate staff or the event organizer can check tickets in.",
  NotEventOrganizer: "Only this event's organizer can do that.",
  TransfersDisabled: "Direct transfers are disabled. Use the resale market.",
  NothingToWithdraw: "Nothing to withdraw.",
  InvalidEventParams: "Invalid event settings. Check price, supply, date, cap (>=100%) and royalty (<=20%).",
  EventDoesNotExist: "That event does not exist.",
  AccessControlUnauthorizedAccount: "Your account does not have the required role.",
  ERC721NonexistentToken: "That ticket does not exist.",
};

const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const short = (a) => a.slice(0, 6) + "…" + a.slice(-4);
const eth = (wei) => { const s = ethers.formatEther(wei); return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s; };
const when = (ts) => new Date(ts * 1000).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

const S = { cfg: null, provider: null, account: null, contract: null, reader: null, chainOk: false,
            roles: {}, balance: 0n, pending: 0n, events: [], tickets: [], tab: "events", gateResult: null };

// ---------------------------------------------------------------- utilities
function toast(msg, kind = "") {
  const el = document.createElement("div");
  el.className = "toast " + kind;
  el.textContent = msg;
  $("#toasts").append(el);
  setTimeout(() => el.remove(), kind === "bad" ? 9000 : 5000);
}

// Ganache, Hardhat and MetaMask nest the revert data differently: search for the first 0x… blob.
function findRevertData(o, depth = 0) {
  if (!o || depth > 5) return null;
  if (typeof o === "string") return /^0x[0-9a-fA-F]{8,}$/.test(o) ? o : null;
  if (typeof o !== "object") return null;
  for (const k of ["data", "result", "error", "info", "originalError", "cause"]) {
    const hit = findRevertData(o[k], depth + 1);
    if (hit) return hit;
  }
  return null;
}
function errorName(e) {
  if (e?.revert?.name) return e.revert.name;
  const data = findRevertData(e);
  try { if (data) return S.reader.interface.parseError(data)?.name; } catch { /* ignore */ }
  return null;
}
function explain(e) {
  if (e?.code === "ACTION_REJECTED" || e?.code === 4001) return "You rejected the request in MetaMask.";
  const name = errorName(e);
  return (name && ERR[name]) || e?.shortMessage || e?.reason || e?.message || "Transaction failed.";
}

async function run(label, fn) {
  if (!S.contract) return toast("Connect MetaMask first.", "bad");
  try {
    toast(label + " – confirm in MetaMask…");
    const tx = await fn(S.contract);
    toast("Transaction sent, waiting for the block…");
    await tx.wait();
    toast(label + " – done.", "ok");
  } catch (e) {
    console.error(e);
    toast(explain(e), "bad");
  }
  await refresh();
}

// --------------------------------------------------------------- connection
async function init() {
  try {
    S.cfg = await (await fetch("contract.json", { cache: "no-store" })).json();
  } catch {
    $("#view").innerHTML = `<div class="empty">contract.json not found.<br>Run <span class="mono">npm run deploy</span> first.</div>`;
    return;
  }
  S.reader = new ethers.Contract(S.cfg.address, S.cfg.abi, new ethers.JsonRpcProvider(NETWORK.rpcUrl, undefined, { staticNetwork: true }));
  if (window.ethereum) {
    window.ethereum.on?.("accountsChanged", () => location.reload());
    window.ethereum.on?.("chainChanged", () => location.reload());
    const accts = await window.ethereum.request({ method: "eth_accounts" }).catch(() => []);
    if (accts.length) await connect(true);
  }
  await refresh();
}

async function connect(silent = false) {
  if (!window.ethereum) return toast("MetaMask was not found. Install the extension first.", "bad");
  try {
    let provider = new ethers.BrowserProvider(window.ethereum);
    if (!silent) await provider.send("eth_requestAccounts", []);
    if (Number((await provider.getNetwork()).chainId) !== S.cfg.chainId) {
      await switchNetwork();
      provider = new ethers.BrowserProvider(window.ethereum);
    }
    const signer = await provider.getSigner();
    S.provider = provider;
    S.account = await signer.getAddress();
    S.contract = new ethers.Contract(S.cfg.address, S.cfg.abi, signer);
    S.reader = S.contract;
    S.chainOk = true;
    if ((await provider.getCode(S.cfg.address)) === "0x") {
      toast("No contract at the saved address. Ganache was reset? Run npm run deploy again.", "bad");
    }
  } catch (e) {
    console.error(e);
    toast(explain(e), "bad");
  }
  await refresh();
}

async function switchNetwork() {
  const chainId = "0x" + S.cfg.chainId.toString(16);
  try {
    await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] });
  } catch (e) {
    if (e.code !== 4902 && !String(e.message).includes("Unrecognized chain")) throw e;
    await window.ethereum.request({ method: "wallet_addEthereumChain", params: [{
      chainId, chainName: NETWORK.chainName, rpcUrls: [NETWORK.rpcUrl],
      nativeCurrency: { name: "Ether", symbol: NETWORK.symbol, decimals: 18 } }] });
  }
}

// -------------------------------------------------------------------- data
async function refresh() {
  try {
    const r = S.reader;
    const n = Number(await r.eventCount());
    S.events = await Promise.all(Array.from({ length: n }, async (_, i) => {
      const e = await r.eventInfo(i + 1);
      return { id: i + 1, name: e.name, organizer: e.organizer, date: Number(e.eventDate), supply: Number(e.maxSupply),
               sold: Number(e.sold), price: e.price, capBps: Number(e.maxResaleBps), royaltyBps: Number(e.royaltyBps),
               perWallet: Number(e.maxPerWallet), open: e.salesOpen };
    }));
    const t = Number(await r.totalTickets());
    S.tickets = await Promise.all(Array.from({ length: t }, async (_, i) => {
      const id = i + 1;
      const [info, owner, listed] = await Promise.all([r.tickets(id), r.ownerOf(id), r.listingPrice(id)]);
      return { id, eventId: Number(info.eventId), serial: Number(info.serial), used: info.used, owner, listed };
    }));
    if (S.account) {
      const [org, gate, admin, pending, bal] = await Promise.all([
        r.hasRole(ROLE.organizer, S.account), r.hasRole(ROLE.gate, S.account), r.hasRole(ROLE.admin, S.account),
        r.pendingWithdrawals(S.account), S.provider.getBalance(S.account)]);
      S.roles = { organizer: org, gate, admin };
      S.pending = pending; S.balance = bal;
    }
  } catch (e) {
    console.error(e);
    toast("Cannot read the blockchain. Is Ganache running on " + NETWORK.rpcUrl + "?", "bad");
  }
  render();
}

const evOf = (id) => S.events.find((e) => e.id === id);
const capOf = (ev) => (ev.price * BigInt(ev.capBps)) / 10000n;

// ------------------------------------------------------------------ render
function render() {
  renderWallet();
  $("#tabs").innerHTML = TABS.map(([k, l]) => `<button role="tab" data-tab="${k}" aria-selected="${S.tab === k}">${l}</button>`).join("");
  const views = { events: vEvents, mine: vMine, market: vMarket, gate: vGate, organizer: vOrganizer, activity: vActivity };
  Promise.resolve(views[S.tab]()).then((html) => { $("#view").innerHTML = html; });
}

function renderWallet() {
  const w = $("#wallet");
  if (!S.account) { w.innerHTML = `<button class="btn" data-act="connect">Connect MetaMask</button>`; return; }
  const roles = ["admin", "organizer", "gate"].filter((r) => S.roles[r]).join(", ");
  w.innerHTML = `
    <span class="pill ok">Ganache · chain ${S.cfg.chainId}</span>
    <span class="pill mono" title="${S.account}">${short(S.account)}</span>
    <span class="pill">${Number(ethers.formatEther(S.balance)).toFixed(3)} ETH</span>
    ${roles ? `<span class="pill">${roles}</span>` : ""}
    ${S.pending > 0n ? `<button class="btn small" data-act="withdraw">Withdraw ${eth(S.pending)} ETH</button>` : ""}`;
}

const head = (title, sub) => `<div class="head"><div><h2>${title}</h2><p>${sub}</p></div>
  <button class="btn ghost small" data-act="refresh">Refresh</button></div>`;

function vEvents() {
  if (!S.events.length) return head("Events", "Upcoming events and ticket sales.") +
    `<div class="empty">No events yet. An organizer can create one in the Organizer tab, or run <span class="mono">npm run seed</span>.</div>`;
  const cards = S.events.map((e) => {
    const ended = e.date * 1000 <= Date.now();
    const soldOut = e.sold >= e.supply;
    const mine = S.account ? S.tickets.filter((t) => t.eventId === e.id).length : 0;
    const status = ended ? `<span class="tag muted">Started</span>` : !e.open ? `<span class="tag warn">Sales paused</span>`
      : soldOut ? `<span class="tag bad">Sold out</span>` : `<span class="tag ok">On sale</span>`;
    const disabled = !S.account || ended || soldOut || !e.open;
    return `<article class="ticket">
      <div class="body">
        <h3>${esc(e.name)}</h3>
        <ul class="meta">
          <li><b>${when(e.date)}</b></li>
          <li>Resale cap <b>${eth(capOf(e))} ETH</b> (${e.capBps / 100}% of face)</li>
          <li>Royalty to organizer <b>${e.royaltyBps / 100}%</b></li>
          <li>Max <b>${e.perWallet}</b> per wallet</li>
          <li>Organizer <span class="mono">${short(e.organizer)}</span></li>
        </ul>
        <div class="bar-supply" aria-hidden="true"><i style="width:${(e.sold / e.supply) * 100}%"></i></div>
        <div class="meta"><span><b>${e.sold}</b> of ${e.supply} sold</span> ${status}</div>
      </div>
      <div class="stub">
        <div class="price">${eth(e.price)} ETH<small>Event #${e.id}</small></div>
        <button class="btn" data-act="buy" data-id="${e.id}" ${disabled ? "disabled" : ""}>${S.account ? "Buy ticket" : "Connect to buy"}</button>
      </div></article>`;
  }).join("");
  return head("Events", "Buy a ticket at the price set by the organizer. Each ticket is an NFT.") + `<div class="grid">${cards}</div>`;
}

function ticketCard(t, stubHtml, bodyExtra = "") {
  const ev = evOf(t.eventId);
  const state = t.used ? `<span class="tag bad">Used</span>` : t.listed > 0n ? `<span class="tag warn">Listed ${eth(t.listed)} ETH</span>` : `<span class="tag ok">Valid</span>`;
  return `<article class="ticket ${t.used ? "used" : ""}">
    <div class="body"><h3>${esc(ev?.name ?? "Event " + t.eventId)}</h3>
      <ul class="meta"><li>Ticket <b>#${t.id}</b></li><li>Serial <b>${t.serial}</b> of ${ev?.supply}</li>
      <li>${ev ? when(ev.date) : ""}</li><li>${state}</li></ul>${bodyExtra}</div>
    <div class="stub">${stubHtml}</div></article>`;
}

function vMine() {
  if (!S.account) return head("My tickets", "Tickets in your wallet.") + `<div class="empty">Connect MetaMask to see your tickets.</div>`;
  const mine = S.tickets.filter((t) => t.owner.toLowerCase() === S.account.toLowerCase());
  if (!mine.length) return head("My tickets", "Tickets in your wallet.") + `<div class="empty">You hold no tickets yet. Buy one in the Events tab.</div>`;
  const cards = mine.map((t) => {
    const ev = evOf(t.eventId);
    if (t.used) return ticketCard(t, `<span class="tag bad">Checked in</span>`);
    const cap = capOf(ev);
    const stub = t.listed > 0n
      ? `<div class="price">${eth(t.listed)} ETH<small>listed</small></div><button class="btn ghost small" data-act="cancel" data-id="${t.id}">Cancel listing</button>`
      : `<label class="field">Resale price (ETH)<input id="rp-${t.id}" value="${eth(cap)}" inputmode="decimal"></label>
         <button class="btn small" data-act="list" data-id="${t.id}">List for resale</button>`;
    return ticketCard(t, stub, `<div class="meta"><span>Maximum resale price: <b>${eth(cap)} ETH</b></span></div>`);
  }).join("");
  return head("My tickets", "List a ticket for resale at or below the cap, or keep it for the gate.") + `<div class="grid">${cards}</div>`;
}

function vMarket() {
  const list = S.tickets.filter((t) => t.listed > 0n && !t.used);
  if (!list.length) return head("Resale market", "Tickets other fans want to sell, never above the cap.") +
    `<div class="empty">No tickets are listed right now.</div>`;
  const cards = list.map((t) => {
    const ev = evOf(t.eventId);
    const own = S.account && t.owner.toLowerCase() === S.account.toLowerCase();
    const royalty = (t.listed * BigInt(ev.royaltyBps)) / 10000n;
    return ticketCard(t, `<div class="price">${eth(t.listed)} ETH<small>face value ${eth(ev.price)}</small></div>
      <button class="btn" data-act="buyResale" data-id="${t.id}" data-price="${t.listed}" ${!S.account || own ? "disabled" : ""}>${own ? "Your listing" : "Buy ticket"}</button>`,
      `<div class="meta"><span>Seller <span class="mono">${short(t.owner)}</span></span><span>Royalty to organizer: <b>${eth(royalty)} ETH</b></span></div>`);
  }).join("");
  return head("Resale market", "Tickets other fans want to sell, never above the cap.") + `<div class="grid">${cards}</div>`;
}

function vGate() {
  const r = S.gateResult;
  const result = !r ? "" : r.error ? `<p class="tag bad">${esc(r.error)}</p>` : `
    <table><tr><th>Ticket</th><td>#${r.id}</td></tr><tr><th>Event</th><td>${esc(r.event)}</td></tr>
    <tr><th>Holder</th><td class="mono">${r.owner}</td></tr>
    <tr><th>Status</th><td>${r.used ? '<span class="tag bad">Already used – deny entry</span>' : '<span class="tag ok">Valid – admit</span>'}</td></tr></table>`;
  return head("Gate check-in", "Staff verify a ticket, then check it in. A ticket can be checked in only once.") + `
    <div class="panel">
      ${S.account && !S.roles.gate ? `<p class="tag warn">This wallet has no gate role. Only gate staff or the event organizer can check tickets in.</p>` : ""}
      <div class="row"><label class="field">Ticket ID<input id="gate-id" inputmode="numeric" value="${r?.id ?? ""}"></label>
        <button class="btn ghost" data-act="verify">Verify</button>
        <button class="btn" data-act="checkin" ${S.account ? "" : "disabled"}>Check in</button></div>
      <div style="margin-top:16px">${result}</div></div>`;
}

function vOrganizer() {
  if (!S.account) return head("Organizer", "Create events and manage staff.") + `<div class="empty">Connect MetaMask to continue.</div>`;
  const inDays = new Date(Date.now() + 7 * 864e5 - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 16);
  const create = S.roles.organizer ? `<div class="panel"><h3>Create event</h3><div class="form" style="margin-top:14px">
      <label class="field">Name<input id="ev-name" value="Blockchain Meetup"></label>
      <label class="field">Ticket price (ETH)<input id="ev-price" value="0.1"></label>
      <label class="field">Supply<input id="ev-supply" type="number" min="1" value="50"></label>
      <label class="field">Date and time<input id="ev-date" type="datetime-local" value="${inDays}"></label>
      <label class="field">Max resale price (% of face)<input id="ev-cap" type="number" min="100" max="300" value="120"></label>
      <label class="field">Royalty on resale (%)<input id="ev-roy" type="number" min="0" max="20" value="10"></label>
      <label class="field">Max tickets per wallet<input id="ev-pw" type="number" min="1" max="255" value="4"></label>
      <button class="btn" data-act="create">Create event</button></div></div>`
    : `<div class="panel"><p class="tag warn">This wallet does not have the organizer role. Ask the admin to grant it.</p></div>`;
  const mine = S.events.filter((e) => e.organizer.toLowerCase() === S.account.toLowerCase()).map((e) => `
    <tr><td>#${e.id} ${esc(e.name)}</td><td>${e.sold}/${e.supply}</td><td>${e.open ? "On sale" : "Paused"}</td>
    <td><button class="btn ghost small" data-act="toggle" data-id="${e.id}" data-open="${e.open ? 0 : 1}">${e.open ? "Pause sales" : "Resume sales"}</button></td></tr>`).join("");
  const admin = S.roles.admin ? `<div class="panel"><h3>Grant a role (admin)</h3><div class="form" style="margin-top:14px">
      <label class="field">Wallet address<input id="gr-addr" class="mono" placeholder="0x…"></label>
      <label class="field">Role<select id="gr-role"><option value="gate">Gate staff</option><option value="organizer">Organizer</option></select></label>
      <button class="btn" data-act="grant">Grant role</button></div></div>` : "";
  return head("Organizer", "Set price and supply, pause sales, and manage gate staff.") +
    `<div class="grid">${create}
     ${mine ? `<div class="panel"><h3>Your events</h3><table><tr><th>Event</th><th>Sold</th><th>Status</th><th></th></tr>${mine}</table></div>` : ""}
     ${admin}</div>`;
}

async function vActivity() {
  let rows = "";
  try {
    const logs = await S.reader.runner.provider.getLogs({ address: S.cfg.address, fromBlock: 0, toBlock: "latest" });
    const iface = S.reader.interface;
    const parsed = logs.map((l) => ({ l, p: (() => { try { return iface.parseLog(l); } catch { return null; } })() }))
      .filter((x) => x.p && x.p.name !== "Approval");
    rows = parsed.slice(-80).reverse().map(({ l, p }) => {
      const args = p.fragment.inputs.map((inp, i) => {
        let v = p.args[i];
        if (inp.type === "address") v = short(v);
        else if (inp.type.startsWith("uint") && /price|amount|royalty$/i.test(inp.name) && !/Bps/.test(inp.name)) v = eth(v) + " ETH";
        else if (inp.type === "tuple") v = "{" + inp.components.map((c, j) => `${c.name}: ${c.type === "uint96" ? eth(v[j]) + " ETH" : v[j]}`).join(", ") + "}";
        else v = String(v);
        return `${inp.name}=${esc(v)}`;
      }).join(" · ");
      return `<tr><td>${l.blockNumber}</td><td><b>${p.name}</b></td><td class="mono">${args}</td></tr>`;
    }).join("");
  } catch (e) { console.error(e); }
  return head("On-chain activity", "Every important state change is emitted as an event. Newest first.") +
    (rows ? `<div class="panel" style="overflow-x:auto"><table><tr><th>Block</th><th>Event</th><th>Details</th></tr>${rows}</table></div>` : `<div class="empty">No events emitted yet.</div>`);
}

// ----------------------------------------------------------------- actions
const num = (id) => Number($("#" + id).value);
const actions = {
  connect: () => connect(),
  refresh: () => refresh(),
  withdraw: () => run("Withdraw", (c) => c.withdraw()),
  buy: (d) => { const ev = evOf(+d.id); return run("Buy ticket", (c) => c.buyTicket(ev.id, { value: ev.price })); },
  list: (d) => {
    let price;
    try { price = ethers.parseEther($("#rp-" + d.id).value.trim()); } catch { return toast("Enter a valid price in ETH.", "bad"); }
    return run("List ticket", (c) => c.listForResale(+d.id, price));
  },
  cancel: (d) => run("Cancel listing", (c) => c.cancelListing(+d.id)),
  buyResale: (d) => run("Buy resale ticket", (c) => c.buyResale(+d.id, { value: BigInt(d.price) })),
  toggle: (d) => run("Update sales", (c) => c.setSalesOpen(+d.id, d.open === "1")),
  create: () => {
    let price;
    try { price = ethers.parseEther($("#ev-price").value.trim()); } catch { return toast("Enter a valid price in ETH.", "bad"); }
    const date = Math.floor(new Date($("#ev-date").value).getTime() / 1000);
    return run("Create event", (c) => c.createEvent({
      name: $("#ev-name").value.trim(), price, maxSupply: num("ev-supply"), eventDate: date,
      maxResaleBps: Math.round(num("ev-cap") * 100), royaltyBps: Math.round(num("ev-roy") * 100), maxPerWallet: num("ev-pw") }));
  },
  grant: () => {
    const addr = $("#gr-addr").value.trim();
    if (!ethers.isAddress(addr)) return toast("Enter a valid wallet address.", "bad");
    return run("Grant role", (c) => c.grantRole(ROLE[$("#gr-role").value], addr));
  },
  verify: async () => {
    const id = $("#gate-id").value.trim();
    try {
      const t = S.tickets.find((x) => x.id === Number(id)) || (await (async () => {
        const [info, owner] = await Promise.all([S.reader.tickets(id), S.reader.ownerOf(id)]);
        return { id: Number(id), eventId: Number(info.eventId), used: info.used, owner };
      })());
      S.gateResult = { id: t.id, event: evOf(t.eventId)?.name ?? "Event " + t.eventId, owner: t.owner, used: t.used };
    } catch (e) { S.gateResult = { id, error: "Ticket #" + id + " does not exist." }; }
    await refresh();
  },
  checkin: async () => {
    const id = $("#gate-id").value.trim();
    if (!/^\d+$/.test(id)) return toast("Enter a ticket ID.", "bad");
    await run("Check in ticket #" + id, (c) => c.checkIn(id));
    await actions.verify();
  },
};

document.addEventListener("click", (e) => {
  const tab = e.target.closest("[data-tab]");
  if (tab) { S.tab = tab.dataset.tab; return render(); }
  const el = e.target.closest("[data-act]");
  if (el && !el.disabled) actions[el.dataset.act]?.({ ...el.dataset });
});

init();
