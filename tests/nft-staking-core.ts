import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import { NftStakingCore } from "../target/types/nft_staking_core";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import {
  MPL_CORE_PROGRAM_ID,
  deserializeAssetV1,
  deserializeCollectionV1,
} from "@metaplex-foundation/mpl-core";
import { lamports, publicKey } from "@metaplex-foundation/umi";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { expect } from "chai";

const POINTS_PER_SECOND = 1_000_000; // 1 reward token per second (6 decimals)
const FREEZE_PERIOD_SECONDS = 2;
const BURN_BONUS = 100_000_000; // 100 reward tokens one-time burn bonus

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("nft-staking-core", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  const program = anchor.workspace.nftStakingCore as Program<NftStakingCore>;
  const user = provider.wallet.publicKey;

  const collectionKeypair = Keypair.generate();
  const nft1Keypair = Keypair.generate();
  const nft2Keypair = Keypair.generate();

  const [updateAuthority] = PublicKey.findProgramAddressSync(
    [Buffer.from("update_authority"), collectionKeypair.publicKey.toBuffer()],
    program.programId
  );

  const [config] = PublicKey.findProgramAddressSync(
    [Buffer.from("config"), collectionKeypair.publicKey.toBuffer()],
    program.programId
  );

  const [rewardsMint] = PublicKey.findProgramAddressSync(
    [Buffer.from("rewards"), config.toBuffer()],
    program.programId
  );

  const [stakeAccount1] = PublicKey.findProgramAddressSync(
    [
      Buffer.from("stake"),
      collectionKeypair.publicKey.toBuffer(),
      nft1Keypair.publicKey.toBuffer(),
    ],
    program.programId
  );

  const [stakeAccount2] = PublicKey.findProgramAddressSync(
    [
      Buffer.from("stake"),
      collectionKeypair.publicKey.toBuffer(),
      nft2Keypair.publicKey.toBuffer(),
    ],
    program.programId
  );

  const userRewardsAta = getAssociatedTokenAddressSync(
    rewardsMint,
    user,
    false,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );

  function toUmiRpcAccount(
    addr: PublicKey,
    info: anchor.web3.AccountInfo<Buffer>
  ) {
    return {
      publicKey: publicKey(addr.toBase58()),
      executable: info.executable,
      owner: publicKey(info.owner.toBase58()),
      lamports: lamports(info.lamports),
      data: new Uint8Array(info.data),
    };
  }

  async function getCollectionTotalStaked(): Promise<string> {
    const info = await provider.connection.getAccountInfo(
      collectionKeypair.publicKey
    );
    expect(info).to.not.be.null;
    const collectionData = deserializeCollectionV1(
      toUmiRpcAccount(collectionKeypair.publicKey, info!)
    );
    const attr = collectionData.attributes?.attributeList.find(
      (a) => a.key === "total_staked"
    );
    expect(attr, "collection must carry total_staked attribute").to.not.be
      .undefined;
    return attr!.value;
  }

  async function getAssetData(assetPubkey: PublicKey) {
    const info = await provider.connection.getAccountInfo(assetPubkey);
    expect(info).to.not.be.null;
    return deserializeAssetV1(toUmiRpcAccount(assetPubkey, info!));
  }

  async function getRewardsRawBalance(): Promise<bigint> {
    const info = await provider.connection.getAccountInfo(userRewardsAta);
    if (!info) return BigInt(0);
    const bal = await provider.connection.getTokenAccountBalance(userRewardsAta);
    return BigInt(bal.value.amount);
  }

  it("Creates a collection with Attributes plugin total_staked = 0", async () => {
    await program.methods
      .createCollection("Turbin3 Core Collection", "https://example.com/col")
      .accountsPartial({
        payer: user,
        collection: collectionKeypair.publicKey,
        updateAuthority,
        systemProgram: SystemProgram.programId,
        mplCoreProgram: MPL_CORE_PROGRAM_ID,
      })
      .signers([collectionKeypair])
      .rpc();

    const totalStaked = await getCollectionTotalStaked();
    expect(totalStaked).to.equal("0");
  });

  it("Initializes stake config with reward rate, freeze period, and burn bonus", async () => {
    await program.methods
      .initializeConfig(
        POINTS_PER_SECOND,
        FREEZE_PERIOD_SECONDS,
        new anchor.BN(BURN_BONUS)
      )
      .accountsPartial({
        admin: user,
        collection: collectionKeypair.publicKey,
        updateAuthority,
        config,
        rewardsMint,
        systemProgram: SystemProgram.programId,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .rpc();

    const cfg = await program.account.config.fetch(config);
    expect(cfg.pointsPerStake).to.equal(POINTS_PER_SECOND);
    expect(cfg.freezePeriod).to.equal(FREEZE_PERIOD_SECONDS);
    expect(cfg.burnBonus.toNumber()).to.equal(BURN_BONUS);
  });

  it("Mints two Core NFTs into the collection", async () => {
    for (const [idx, kp] of [nft1Keypair, nft2Keypair].entries()) {
      await program.methods
        .mintNft(`Core NFT #${idx + 1}`, `https://example.com/nft/${idx + 1}`)
        .accountsPartial({
          user,
          nft: kp.publicKey,
          collection: collectionKeypair.publicKey,
          updateAuthority,
          systemProgram: SystemProgram.programId,
          mplCoreProgram: MPL_CORE_PROGRAM_ID,
        })
        .signers([kp])
        .rpc();
    }
  });

  it("Stakes both NFTs, attaches FreezeDelegate + BurnDelegate, and increments total_staked", async () => {
    // Stake NFT #1
    await program.methods
      .stake()
      .accountsPartial({
        user,
        updateAuthority,
        config,
        stakeAccount: stakeAccount1,
        nft: nft1Keypair.publicKey,
        collection: collectionKeypair.publicKey,
        mplCoreProgram: MPL_CORE_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .rpc();

    const sa1 = await program.account.stakeAccount.fetch(stakeAccount1);
    expect(sa1.owner.toBase58()).to.equal(user.toBase58());
    expect(sa1.asset.toBase58()).to.equal(nft1Keypair.publicKey.toBase58());
    expect(sa1.stakedAt.toNumber()).to.be.greaterThan(0);

    const asset1 = await getAssetData(nft1Keypair.publicKey);
    expect(asset1.freezeDelegate?.frozen).to.equal(true);
    expect(asset1.freezeDelegate?.authority.type).to.equal("Address");
    if (asset1.freezeDelegate?.authority.type === "Address") {
      expect(asset1.freezeDelegate.authority.address.toString()).to.equal(
        updateAuthority.toBase58()
      );
    }
    expect(asset1.burnDelegate).to.not.be.undefined;
    expect(asset1.burnDelegate?.authority.type).to.equal("Address");
    if (asset1.burnDelegate?.authority.type === "Address") {
      expect(asset1.burnDelegate.authority.address.toString()).to.equal(
        updateAuthority.toBase58()
      );
    }
    expect(await getCollectionTotalStaked()).to.equal("1");

    // Stake NFT #2
    await program.methods
      .stake()
      .accountsPartial({
        user,
        updateAuthority,
        config,
        stakeAccount: stakeAccount2,
        nft: nft2Keypair.publicKey,
        collection: collectionKeypair.publicKey,
        mplCoreProgram: MPL_CORE_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .rpc();

    const asset2 = await getAssetData(nft2Keypair.publicKey);
    expect(asset2.freezeDelegate?.frozen).to.equal(true);
    expect(asset2.burnDelegate).to.not.be.undefined;
    expect(await getCollectionTotalStaked()).to.equal("2");
  });

  it("Rejects unstake before freeze period has elapsed", async () => {
    let failed = false;
    try {
      await program.methods
        .unstake()
        .accountsPartial({
          user,
          updateAuthority,
          config,
          stakeAccount: stakeAccount1,
          rewardsMint,
          userRewardsAta,
          nft: nft1Keypair.publicKey,
          collection: collectionKeypair.publicKey,
          mplCoreProgram: MPL_CORE_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
          tokenProgram: TOKEN_PROGRAM_ID,
          associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        })
        .rpc();
    } catch (err: any) {
      failed = true;
      expect(err.toString()).to.include("FreezePeriodNotElapsed");
    }
    expect(failed, "unstake before freeze period must fail").to.equal(true);
  });

  it("Claims accrued rewards without unstaking, resets staked_at, and keeps NFT frozen", async () => {
    // Wait for staking time to accrue on-chain
    await sleep(3000);

    const saBefore = await program.account.stakeAccount.fetch(stakeAccount1);
    const balanceBefore = await getRewardsRawBalance();

    await program.methods
      .claimRewards()
      .accountsPartial({
        user,
        updateAuthority,
        config,
        stakeAccount: stakeAccount1,
        rewardsMint,
        userRewardsAta,
        nft: nft1Keypair.publicKey,
        collection: collectionKeypair.publicKey,
        mplCoreProgram: MPL_CORE_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      })
      .rpc();

    const balanceAfter = await getRewardsRawBalance();
    const minted = balanceAfter - balanceBefore;
    expect(Number(minted)).to.be.greaterThanOrEqual(POINTS_PER_SECOND);

    // StakeAccount remains open and staked_at has been reset to a newer timestamp
    const saAfter = await program.account.stakeAccount.fetch(stakeAccount1);
    expect(saAfter.stakedAt.toNumber()).to.be.greaterThan(
      saBefore.stakedAt.toNumber()
    );

    // NFT remains frozen and staked, and collection total_staked stays at 2
    const asset1 = await getAssetData(nft1Keypair.publicKey);
    expect(asset1.freezeDelegate?.frozen).to.equal(true);
    const stakedAttr = asset1.attributes?.attributeList.find(
      (a) => a.key === "staked"
    );
    expect(stakedAttr?.value).to.equal("true");
    expect(await getCollectionTotalStaked()).to.equal("2");
  });

  it("Burns staked NFT #2 via BurnDelegate for one-time bonus, closes StakeAccount, and decrements total_staked", async () => {
    const balanceBefore = await getRewardsRawBalance();

    await program.methods
      .burnStakedNft()
      .accountsPartial({
        user,
        updateAuthority,
        config,
        stakeAccount: stakeAccount2,
        rewardsMint,
        userRewardsAta,
        nft: nft2Keypair.publicKey,
        collection: collectionKeypair.publicKey,
        mplCoreProgram: MPL_CORE_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      })
      .rpc();

    // Exact burn bonus minted to user's ATA
    const balanceAfter = await getRewardsRawBalance();
    expect(Number(balanceAfter - balanceBefore)).to.equal(BURN_BONUS);

    // NFT #2 is permanently burned (account zeroed/closed by mpl-core BurnV1)
    const burnedAssetInfo = await provider.connection.getAccountInfo(
      nft2Keypair.publicKey
    );
    expect(
      burnedAssetInfo === null ||
        burnedAssetInfo.data.length === 0 ||
        burnedAssetInfo.data[0] === 0,
      "burned Core asset must be uninitialized or closed"
    ).to.equal(true);

    // StakeAccount #2 is closed back to user
    const closedStakeInfo = await provider.connection.getAccountInfo(
      stakeAccount2
    );
    expect(closedStakeInfo).to.be.null;

    // Collection total_staked decremented from 2 -> 1
    expect(await getCollectionTotalStaked()).to.equal("1");
  });

  it("Unstakes NFT #1 after freeze period, mints remaining rewards, thaws NFT, closes StakeAccount, and decrements total_staked to 0", async () => {
    // Wait for freeze period to elapse after claim_rewards reset staked_at
    await sleep((FREEZE_PERIOD_SECONDS + 1) * 1000);

    const balanceBefore = await getRewardsRawBalance();

    await program.methods
      .unstake()
      .accountsPartial({
        user,
        updateAuthority,
        config,
        stakeAccount: stakeAccount1,
        rewardsMint,
        userRewardsAta,
        nft: nft1Keypair.publicKey,
        collection: collectionKeypair.publicKey,
        mplCoreProgram: MPL_CORE_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      })
      .rpc();

    // Additional rewards minted since claim_rewards
    const balanceAfter = await getRewardsRawBalance();
    expect(Number(balanceAfter - balanceBefore)).to.be.greaterThanOrEqual(
      FREEZE_PERIOD_SECONDS * POINTS_PER_SECOND
    );

    // NFT #1 is thawed, BurnDelegate revoked, and Attributes reset
    const asset1 = await getAssetData(nft1Keypair.publicKey);
    expect(asset1.freezeDelegate?.frozen).to.equal(false);
    expect(asset1.burnDelegate).to.be.undefined;
    const stakedAttr = asset1.attributes?.attributeList.find(
      (a) => a.key === "staked"
    );
    expect(stakedAttr?.value).to.equal("false");

    // StakeAccount #1 is closed back to user
    const closedStakeInfo = await provider.connection.getAccountInfo(
      stakeAccount1
    );
    expect(closedStakeInfo).to.be.null;

    // Collection total_staked decremented from 1 -> 0
    expect(await getCollectionTotalStaked()).to.equal("0");
  });
});
