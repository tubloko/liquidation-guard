// The lending protocols the decoders read: Kamino Lend (main market), marginfi (main group), Jupiter Lend (vaults).
export const LENDING_PROTOCOLS = ["kamino", "marginfi", "jlend"] as const;
export type LendingProtocol = (typeof LENDING_PROTOCOLS)[number];
