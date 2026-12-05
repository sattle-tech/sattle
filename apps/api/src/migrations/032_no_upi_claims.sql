-- Until now a UPI payment said from the app, and anything said on a shared
-- link, was a claim (014, 020, 026) that moved nothing until the person owed
-- confirmed it. Now what is said settles a debt at once (031), so nothing
-- makes a claim and the table goes.
--
-- Just before this runs, each claim still waiting that fits what is owed is
-- carried over as the settlement it would be now (carryOverClaims.ts), so
-- nobody's word that they paid is lost. One the person owed said didn't
-- arrive, or that no longer fits its debt, goes with the table.

DROP TABLE IF EXISTS upi_claims;
