use anchor_lang::error_code;

#[error_code]
pub enum StakingError {
    #[msg("NFT owner key mismatch")]
    InvalidOwner,
    #[msg("Invalid update authority")]
    InvalidAuthority,
    #[msg("NFT asset key mismatch")]
    InvalidAsset,
    #[msg("NFT already staked")]
    AlreadyStaked,
    #[msg("NFT not staked")]
    NotStaked,
    #[msg("Invalid timestamp value")]
    InvalidTimestamp,
    #[msg("NFT freeze period not elapsed")]
    FreezePeriodNotElapsed,
    #[msg("No rewards accrued yet")]
    NoRewardsToClaim,
    #[msg("Invalid collection total_staked attribute")]
    InvalidTotalStaked,
    #[msg("Arithmetic overflow or underflow")]
    Overflow,
}
