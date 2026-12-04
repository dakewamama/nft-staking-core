use anchor_lang::prelude::*;

#[account]
#[derive(InitSpace)]
pub struct Config {
    pub points_per_stake: u32,   // Reward base units earned per second staked
    pub freeze_period: u32,      // Minimum staking duration in seconds before unstaking
    pub burn_bonus: u64,         // Large one-time bonus reward for burning a staked NFT
    pub rewards_bump: u8,        // Bump seed for the rewards mint PDA
    pub config_bump: u8,         // Bump seed for the config account PDA
}
