// GMTrade (GMX-Solana) constants. Clean room: every value below comes from the program's on-chain Anchor IDL
// (gmsol_store 0.11.0, read from the IDL account of the program), from raw account data, or from GMTrade's public
// keeper API; the source of each one is logged in docs/gmtrade.md. No SDK or program source was used.
import { b58encode } from "../tx/base58.ts";

/** The GMTrade store program (`address` of the on-chain IDL; executable, BPF upgradeable loader). */
export const GMTRADE_PROGRAM = "Gmso1uvJnLbawvw7yezdfCDcPydwW2s2iqG3w6MDucLo";
/** The one Store account every Position and Market points to (Position.store / Market.store, observed on chain). */
export const GMTRADE_STORE = "CTDLvGGXnoxvqLyTpGzdGLg9pD6JexKxKXSV8tqqo8bN";

/** Anchor account discriminators, as listed in the IDL `accounts` section. */
export const DISC = {
  position: new Uint8Array([170, 188, 143, 228, 122, 64, 247, 208]),
  market: new Uint8Array([219, 190, 213, 55, 0, 227, 198, 154]),
};
export const POSITION_DISC_B58 = b58encode(DISC.position);

/** Account sizes: 8-byte discriminator + the bytemuck (repr C) struct laid out from the IDL; equal to every account
 *  of that type on chain (59,024 positions and 103 markets on 2026-12-08). */
export const POSITION_SIZE = 680;
export const MARKET_SIZE = 9176;

/** Position.owner offset: the wallet (a system account; checked against the keeper API's `user.positions`). */
export const POSITION_OWNER_AT = 56;
/** Discovery slice: Position.state.size_in_usd (u128). Zero = an empty position account (kept after a close). */
export const POSITION_SIZE_SLICE = { offset: 216, length: 16 } as const;

/** IDL constants: MARKET_USD_UNIT (1e20, the unit of USD values and factors) and FUNDING_AMOUNT_PER_SIZE_ADJUSTMENT. */
export const USD_UNIT = 10n ** 20n;
export const FUNDING_ADJ = 10n ** 10n;

/** GMTrade's public keeper API (GraphQL, CORS *): token prices. The cockpit asks for every Store token, so no wallet
 *  and not even the set of a wallet's markets is sent to it. */
export const KEEPER_API = "https://keeper-prod-api.gmtrade.xyz/graphql";

/** Max age of a keeper price used for a risk state. The API reports heartbeatDuration = 120 s for its tokens; a price
 *  older than this makes the row Unknown (fail closed). */
export const MAX_PRICE_AGE_S = 300;
