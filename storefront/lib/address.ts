import type { Customer } from "./types";

/** "Austin, TX 78701, US" */
export const cityLine = (c: Customer) => `${c.city}${c.state ? `, ${c.state}` : ""} ${c.zip}, ${c.country}`;
