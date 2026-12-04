use anchor_lang::prelude::*;
use anchor_spl::{
    associated_token::AssociatedToken,
    token_interface::{mint_to_checked, Mint, MintToChecked, TokenAccount, TokenInterface},
};
use mpl_core::{
    accounts::{BaseAssetV1, BaseCollectionV1},
    fetch_plugin,
    instructions::{
        RemovePluginV1CpiBuilder, RevokePluginAuthorityV1CpiBuilder, UpdatePluginV1CpiBuilder,
    },
    types::{
        Attribute, Attributes, BurnDelegate, FreezeDelegate, Plugin, PluginType, UpdateAuthority,
    },
    ID as MPL_CORE_ID,
};

use crate::errors::StakingError;
use crate::instructions::helpers::adjust_collection_total_staked;
use crate::state::{Config, StakeAccount};

#[derive(Accounts)]
pub struct Unstake<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    /// CHECK: PDA Update authority
    #[account(
        seeds = [b"update_authority", collection.key().as_ref()],
        bump
    )]
    pub update_authority: UncheckedAccount<'info>,
    #[account(
        seeds = [b"config", collection.key().as_ref()],
        bump = config.config_bump
    )]
    pub config: Account<'info, Config>,
    #[account(
        mut,
        close = user,
        seeds = [b"stake", collection.key().as_ref(), nft.key().as_ref()],
        bump = stake_account.bump,
        constraint = stake_account.owner == user.key() @ StakingError::InvalidOwner,
        constraint = stake_account.asset == nft.key() @ StakingError::InvalidAsset,
        constraint = stake_account.collection == collection.key() @ StakingError::InvalidAuthority,
    )]
    pub stake_account: Account<'info, StakeAccount>,
    #[account(
        mut,
        seeds = [b"rewards", config.key().as_ref()],
        bump = config.rewards_bump
    )]
    pub rewards_mint: InterfaceAccount<'info, Mint>,
    #[account(
        init_if_needed,
        payer = user,
        associated_token::mint = rewards_mint,
        associated_token::authority = user,
        associated_token::token_program = token_program,
    )]
    pub user_rewards_ata: InterfaceAccount<'info, TokenAccount>,
    /// CHECK: NFT account validated against BaseAssetV1 and checked by mpl-core
    #[account(mut)]
    pub nft: UncheckedAccount<'info>,
    /// CHECK: Collection account validated against BaseCollectionV1 and checked by mpl-core
    #[account(mut)]
    pub collection: UncheckedAccount<'info>,
    /// CHECK: This is the ID of the Metaplex Core program
    #[account(address = MPL_CORE_ID)]
    pub mpl_core_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    pub token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
}

impl<'info> Unstake<'info> {
    pub fn unstake(&mut self, bumps: &UnstakeBumps) -> Result<()> {
        // Verify NFT owner, collection membership, and collection update authority
        let base_asset = BaseAssetV1::try_from(&self.nft.to_account_info())?;
        require!(base_asset.owner == self.user.key(), StakingError::InvalidOwner);
        require!(
            base_asset.update_authority == UpdateAuthority::Collection(self.collection.key()),
            StakingError::InvalidAuthority
        );
        let base_collection = BaseCollectionV1::try_from(&self.collection.to_account_info())?;
        require!(
            base_collection.update_authority == self.update_authority.key(),
            StakingError::InvalidAuthority
        );

        let collection_key = self.collection.key();
        let signer_seeds = &[
            b"update_authority",
            collection_key.as_ref(),
            &[bumps.update_authority],
        ];

        let current_timestamp = Clock::get()?.unix_timestamp;
        let elapsed_seconds = current_timestamp
            .checked_sub(self.stake_account.staked_at)
            .ok_or(StakingError::InvalidTimestamp)?;
        require!(
            elapsed_seconds >= self.config.freeze_period as i64,
            StakingError::FreezePeriodNotElapsed
        );

        // Reset Asset Attributes ("staked" = "false", "staked_at" = "0")
        let (_, fetched_attribute_list, _) = fetch_plugin::<BaseAssetV1, Attributes>(
            &self.nft.to_account_info(),
            PluginType::Attributes,
        )
        .map_err(|_| StakingError::NotStaked)?;

        let mut attribute_list: Vec<Attribute> =
            Vec::with_capacity(fetched_attribute_list.attribute_list.len());
        let mut staked_value: Option<&str> = None;

        for attribute in &fetched_attribute_list.attribute_list {
            match attribute.key.as_str() {
                "staked" => {
                    staked_value = Some(&attribute.value);
                    attribute_list.push(Attribute {
                        key: "staked".to_string(),
                        value: "false".to_string(),
                    });
                }
                "staked_at" => {
                    attribute_list.push(Attribute {
                        key: "staked_at".to_string(),
                        value: "0".to_string(),
                    });
                }
                _ => {
                    attribute_list.push(attribute.clone());
                }
            }
        }
        require!(staked_value == Some("true"), StakingError::NotStaked);

        UpdatePluginV1CpiBuilder::new(&self.mpl_core_program.to_account_info())
            .asset(&self.nft.to_account_info())
            .collection(Some(&self.collection.to_account_info()))
            .payer(&self.user.to_account_info())
            .authority(Some(&self.update_authority.to_account_info()))
            .system_program(&self.system_program.to_account_info())
            .plugin(Plugin::Attributes(Attributes { attribute_list }))
            .invoke_signed(&[signer_seeds])?;

        // Thaw FreezeDelegate (frozen: false)
        UpdatePluginV1CpiBuilder::new(&self.mpl_core_program.to_account_info())
            .asset(&self.nft.to_account_info())
            .collection(Some(&self.collection.to_account_info()))
            .payer(&self.user.to_account_info())
            .authority(Some(&self.update_authority.to_account_info()))
            .system_program(&self.system_program.to_account_info())
            .plugin(Plugin::FreezeDelegate(FreezeDelegate { frozen: false }))
            .invoke_signed(&[signer_seeds])?;

        // Revoke BurnDelegate authority back to owner and remove BurnDelegate plugin on unstake
        if fetch_plugin::<BaseAssetV1, BurnDelegate>(
            &self.nft.to_account_info(),
            PluginType::BurnDelegate,
        )
        .is_ok()
        {
            RevokePluginAuthorityV1CpiBuilder::new(&self.mpl_core_program.to_account_info())
                .asset(&self.nft.to_account_info())
                .collection(Some(&self.collection.to_account_info()))
                .payer(&self.user.to_account_info())
                .authority(Some(&self.update_authority.to_account_info()))
                .system_program(&self.system_program.to_account_info())
                .plugin_type(PluginType::BurnDelegate)
                .invoke_signed(&[signer_seeds])?;

            RemovePluginV1CpiBuilder::new(&self.mpl_core_program.to_account_info())
                .asset(&self.nft.to_account_info())
                .collection(Some(&self.collection.to_account_info()))
                .payer(&self.user.to_account_info())
                .authority(Some(&self.user.to_account_info()))
                .system_program(&self.system_program.to_account_info())
                .plugin_type(PluginType::BurnDelegate)
                .invoke()?;
        }

        // Decrement collection-level "total_staked" attribute
        adjust_collection_total_staked(
            &self.mpl_core_program.to_account_info(),
            &self.collection.to_account_info(),
            &self.user.to_account_info(),
            &self.update_authority.to_account_info(),
            &self.system_program.to_account_info(),
            signer_seeds,
            -1,
        )?;

        // Mint accrued SPL reward tokens to user's ATA
        let reward_amount = (elapsed_seconds as u64)
            .checked_mul(self.config.points_per_stake as u64)
            .ok_or(StakingError::Overflow)?;

        if reward_amount > 0 {
            let config_seeds = &[
                b"config",
                collection_key.as_ref(),
                &[self.config.config_bump],
            ];
            let config_signer_seeds = &[&config_seeds[..]];

            mint_to_checked(
                CpiContext::new_with_signer(
                    self.token_program.to_account_info(),
                    MintToChecked {
                        mint: self.rewards_mint.to_account_info(),
                        to: self.user_rewards_ata.to_account_info(),
                        authority: self.config.to_account_info(),
                    },
                    config_signer_seeds,
                ),
                reward_amount,
                self.rewards_mint.decimals,
            )?;
        }

        Ok(())
    }
}
