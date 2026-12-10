// Who a question is counted against, as a salted hash that changes every UTC day (the store cannot link days):
// without login the network (IPv4 address, IPv6 /64, lib/waitlist/waitlist.ts ipSubject); after login the verified
// e-mail (lower case). Never stored: the IP, the e-mail.
import { createHash } from "node:crypto";
import { ipSubject } from "../waitlist/waitlist";
import { dayId, type Identity } from "./quota";

const h = (salt: string, day: string, kind: string, v: string) => createHash("sha256").update(`${salt}\n${day}\n${kind}\n${v}`).digest("hex").slice(0, 32);

export const networkOf = (ip: string) => ipSubject(ip);
export const anonIdentity = (ip: string, salt: string, now: number): Identity => ({ kind: "anon", key: `a${h(salt, dayId(now), "net", networkOf(ip))}` });
export const userIdentity = (email: string, salt: string, now: number): Identity => ({ kind: "user", key: `u${h(salt, dayId(now), "email", email.trim().toLowerCase())}` });
