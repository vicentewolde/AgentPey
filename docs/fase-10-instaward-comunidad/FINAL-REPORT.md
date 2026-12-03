# Final report · AgentPey, November Instaward

**Project:** AgentPey · **Instaward:** submitted to Stellar Chile (Stellar Passport) on 9 Nov 2026, USD 4,000 requested ·
**Sprint:** 11 Nov → 10 Dec 2026 · **Network:** Stellar testnet · **Written:** 3 Dec 2026

This report compares what was submitted to the chapter with what works today, and says plainly what was not done. Every
transaction hash is in the [verification table](evidencia/T205.md). Spanish version: [INFORME-FINAL.md](INFORME-FINAL.md).

## In one sentence

An AI assistant buys from a real store, the payment waits in a Stellar escrow until the buyer is satisfied, and if
something goes wrong the buyer opens a claim from the same chat, with a photo sealed on the network, and an arbiter decides
the refund. This works today at [countab.com](https://countab.com) with Claude. The arrival totem was not built.

## Deliverable 1 · Protection for any purchase — delivered

| Promised | Delivered |
|---|---|
| Escrow released when the buyer confirms, or when the claim window passes | Escrow v2 with `confirm`, 43 contract tests; live at Countab (`CASIEUGB…ZF3V`) |
| Physical and digital goods | Both, live at Countab: NFC stickers shipped through Shopify, and a digital pass delivered by download |
| Claims with evidence sealed on Stellar | The file's fingerprint is sealed inside the claim; used in a real claim on 3 Dec |
| One spending account per buyer, with its own limits | Each wallet pays from its own `policy_rail` with its own agent key |
| Two new assistant actions | `confirm_purchase` and `attach_evidence` at `mcp.agentpey.com`, used from Claude on 3 Dec |
| Evidence: contract and tests; release confirmed by the buyer; release after the claim window; claim with sealed evidence; over-limit payment rejected by the network | All of it, first in a rehearsal and again live at Countab ([verification](evidencia/T205.md)) |

## Deliverable 2 · Real purchases — delivered for what each purchase had to show, short on the number of buyers

**Countab** (formerly Tapline) runs at [countab.com](https://countab.com), in English and Spanish, connected to AgentPey with
its own escrow. All purchases were made through Claude with the AgentPey connector, and are listed from Stellar at
[agentpey.com/compras](https://agentpey.com/compras):

| Order | Kind | Outcome |
|---|---|---|
| `ord_mx6z7ln559d3561645` | digital | released when the window passed |
| `ord_mx823bvkd7079f5679` | digital | **confirmed by the buyer**, signing with their own wallet ([tx](https://stellar.expert/explorer/testnet/tx/a5deb22d45f3174fd9f26445ad28c06724d7b8f95c3ab09a3073d678a55c2618)) |
| `ord_mx82bindb09432febf` | **physical** | shipped through Shopify and released |
| `ord_mx82ezw96bb5638317` | digital | **claim with evidence → arbiter's verdict → partial refund**, 0.52 of 1.04 USDC ([tx](https://stellar.expert/explorer/testnet/tx/8646c6f4c91b93f69d625649a2ecb54f7d7ade9f156ee03c564ce92c05501f24)) |
| `ord_mx81lmbaf9a4785847` | digital | a simulated buyer with a sponsored account; held |

**Where this falls short of what was submitted:**
- **5 or more community members** were promised. The buyers were **the project's author and one simulated person**; no
  community member bought.
- **Screen recordings** were promised. None were made in this sprint.
- The store sells NFC cards and stickers, a digital event pass and festival products, not printed event badges.

## Deliverable 3 · Arrival totem — not delivered

Dropped on 2 Dec, together with the NFC cards and the handover event: there is no totem, no reader, no organizer view, no
Luma or Passport reading, and no video. No Instaward funds were disbursed, so there is no amount to return or reassign.

## Done beyond the submission

- **AgentPey Names:** `vicente*agentpey.com` as a Stellar payment name (SEP-2), working in LOBSTR and Varial, with real
  test transfers.
- **Countab, bilingual and buyable through an assistant:** a "How to buy" guide, photos and copy for all 12 products, and
  digital orders that need no shipping address.
- **The Cuenta global panel** at `agentpey.com/cuenta/`, for the December application.

## What we learned

- Short claim windows (10 minutes) are good for testing but pass unnoticed: the first pass was released before anyone
  tried to confirm it.
- A claim seals its files when it opens; a file added afterwards is not part of it. Buyers need to be told this up front.
- The arbiter does not see a photo's content, only that it is the sealed file. So the file's name and the description must
  match: a claim with a misnamed photo received half the refund.
- Operations fail silently when credentials expire (the MCP's credential, the arbiter's API key). Expiry dates now live in
  the project status, to be renewed ahead of time.

## Closing

- [x] Final review with the Chapter Lead: done (3 Dec).
- [x] Evidence: [verification table](evidencia/T205.md), [purchases at Countab](evidencia/T194.md), [deliverable 1 run](evidencia/T190.md).
