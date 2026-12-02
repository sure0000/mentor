const { app } = require("electron");
const { mkdirSync } = require("node:fs");
const { join } = require("node:path");

// Never open the developer's library or register a protocol while testing.
const profile = process.env.MENTOR_TEST_PROFILE;
if (!profile) throw new Error("Missing test profile");
mkdirSync(join(profile, "logs"), { recursive: true });
app.setPath("appData", profile);
app.setPath("logs", join(profile, "logs"));
app.setAsDefaultProtocolClient = () => false;
require("../../main");
