use anchor_lang::prelude::*;
use mpl_core::{
    accounts::BaseCollectionV1,
    fetch_plugin,
    instructions::UpdateCollectionPluginV1CpiBuilder,
    types::{Attribute, Attributes, Plugin, PluginType},
};

use crate::errors::StakingError;

pub const TOTAL_STAKED_KEY: &str = "total_staked";

/// Reads the Collection's `Attributes` plugin via
/// `mpl_core::fetch_plugin::<BaseCollectionV1, Attributes>`, adjusts
/// `"total_staked"` by `delta` (`+1` on stake, `-1` on unstake/burn), and
/// persists the updated plugin via `UpdateCollectionPluginV1CpiBuilder`.
pub fn adjust_collection_total_staked<'info>(
    mpl_core_program: &AccountInfo<'info>,
    collection: &AccountInfo<'info>,
    payer: &AccountInfo<'info>,
    update_authority: &AccountInfo<'info>,
    system_program: &AccountInfo<'info>,
    signer_seeds: &[&[u8]],
    delta: i64,
) -> Result<u64> {
    let (_, fetched_attributes, _) =
        fetch_plugin::<BaseCollectionV1, Attributes>(collection, PluginType::Attributes)
            .map_err(|_| StakingError::InvalidTotalStaked)?;

    let mut updated_attributes = Vec::with_capacity(fetched_attributes.attribute_list.len());
    let mut found = false;
    let mut new_total: u64 = 0;

    for attribute in fetched_attributes.attribute_list {
        if attribute.key == TOTAL_STAKED_KEY {
            let current = attribute
                .value
                .parse::<u64>()
                .map_err(|_| StakingError::InvalidTotalStaked)?;
            new_total = if delta >= 0 {
                current
                    .checked_add(delta as u64)
                    .ok_or(StakingError::Overflow)?
            } else {
                current
                    .checked_sub(delta.unsigned_abs())
                    .ok_or(StakingError::Overflow)?
            };
            updated_attributes.push(Attribute {
                key: TOTAL_STAKED_KEY.to_string(),
                value: new_total.to_string(),
            });
            found = true;
        } else {
            updated_attributes.push(attribute);
        }
    }

    require!(found, StakingError::InvalidTotalStaked);

    UpdateCollectionPluginV1CpiBuilder::new(mpl_core_program)
        .collection(collection)
        .payer(payer)
        .authority(Some(update_authority))
        .system_program(system_program)
        .plugin(Plugin::Attributes(Attributes {
            attribute_list: updated_attributes,
        }))
        .invoke_signed(&[signer_seeds])?;

    Ok(new_total)
}
