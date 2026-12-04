# NFT Staking Core (`nft-staking-core`)

Non-custodial Metaplex Core (`mpl-core`) NFT staking program built with Anchor, implementing Task 1 (Mandatory Core Plugins): `FreezeDelegate` + `BurnDelegate` staking, reward claiming without unstaking, burn-to-earn, and collection-level staking stats via the `Attributes` plugin.

---

## Architecture & State

### PDAs

| Account | Seeds | Description |
|---|---|---|
| `update_authority` | `["update_authority", collection]` | Program authority PDA for the Core collection and plugin delegate authority (`FreezeDelegate`, `BurnDelegate`, `Attributes`). |
| `config` | `["config", collection]` | Stores `points_per_stake` (reward base units/sec), `freeze_period` (minimum seconds before unstake), `burn_bonus` (one-time burn reward), and PDA bumps; also acts as mint authority for `rewards_mint`. |
| `rewards_mint` | `["rewards", config]` | SPL reward token mint (6 decimals). |
| `stake_account` | `["stake", collection, nft]` | Per-staked-NFT `StakeAccount` PDA storing `owner`, `asset`, `collection`, `staked_at`, and `bump`. Closed back to the user on `unstake` or `burn_staked_nft`. |

---

## Instructions

1. **`create_collection(name, uri)`**
   Creates a Metaplex Core collection owned by the program's `update_authority` PDA and initializes the collection-level `Attributes` plugin with `"total_staked" = "0"`.
2. **`mint_nft(name, uri)`**
   Mints a Metaplex Core Asset into the collection with the caller as owner.
3. **`initialize_config(points_per_stake, freeze_period, burn_bonus)`**
   Initializes the collection's staking `Config` PDA and SPL `rewards_mint`.
4. **`stake()`**
   - Creates the `StakeAccount` PDA recording `staked_at = Clock::get()?.unix_timestamp`.
   - Sets asset `Attributes` (`staked = "true"`, `staked_at`).
   - Attaches both `BurnDelegate` and `FreezeDelegate { frozen: true }` with the program's `update_authority` PDA as plugin authority.
   - Reads collection `Attributes` via `mpl_core::fetch_plugin::<BaseCollectionV1, Attributes>` and increments `"total_staked"` via `UpdateCollectionPluginV1CpiBuilder`.
5. **`claim_rewards()`**
   - Calculates accrued SPL rewards from `Clock::get()?.unix_timestamp - stake_account.staked_at`.
   - Mints reward tokens to the user's ATA, resets `stake_account.staked_at` (and asset `staked_at`), and keeps the NFT frozen (`FreezeDelegate` untouched) and `StakeAccount` open.
6. **`burn_staked_nft()`**
   - Thaws `FreezeDelegate` (`frozen: false`) via `UpdatePluginV1CpiBuilder` signed by `update_authority` PDA.
   - Permanently burns the staked NFT via `BurnV1CpiBuilder` signed by `update_authority` PDA (using `BurnDelegate`).
   - Mints the one-time `burn_bonus` SPL reward to the user's ATA.
   - Decrements `"total_staked"` on the collection and closes `StakeAccount` back to the user.
7. **`unstake()`**
   - Verifies `freeze_period` has elapsed since `stake_account.staked_at`.
   - Resets asset `Attributes`, thaws `FreezeDelegate` (`frozen: false`), revokes `BurnDelegate`, decrements `"total_staked"` on the collection, mints accrued rewards to the user's ATA, and closes `StakeAccount` back to the user.

---

## Setup & Running Tests

### Prerequisites

- Rust toolchain (`1.89.0` per `rust-toolchain.toml`)
- Solana / Agave CLI (`solana-test-validator`, `cargo-build-sbf`)
- Anchor CLI `0.32.1`
- Node.js & Yarn

### Install Dependencies & Run Tests

`Anchor.toml` loads the Metaplex Core program (`CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d`) directly from `tests/fixtures/mpl_core.so` at localnet genesis so `anchor test` runs deterministically without external RPC dependencies.

```bash
yarn install
anchor test
```
