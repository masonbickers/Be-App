"""From server/, run python3 athlete-engine/pack.py then npm install --ignore-scripts."""
from pathlib import Path
import tempfile, subprocess, shutil
vendor=Path("vendor").resolve()
with tempfile.TemporaryDirectory() as tmp:
    subprocess.run(["tar","-xzf",vendor/"trainer-mcp-engine-1.0.8-rc.6.tgz","-C",tmp],check=True)
    root=Path(tmp)/"package"
    def patch(name, needle, replacement):
        f=root/name
        src=f.read_text()
        assert src.count(needle)==1, (name,needle)
        f.write_text(src.replace(needle,replacement))
    patch("package.json","1.0.8-rc.6","1.0.9-rc.1")
    shutil.copy(Path(__file__).with_name("athlete.mjs"),root/"mcp")
    patch("mcp/server.mjs",'import express',"""import { athleteScopes } from "./athlete.mjs";
import express""")
    patch("mcp/server.mjs",'const scopesSupported = [',"""const scopesSupported = [
    ...(config.athleteAccess && config.fitnessStore ? athleteScopes : []),""")
    patch("mcp/server.mjs",'weightLogging: Boolean',"""athleteProfile: Boolean(config.athleteAccess && req.auth && fitnessStore &&
        await config.athleteAccess(req.auth.extra.uid, req.auth.clientId)),
      weightLogging: Boolean""")
    patch("mcp/tools.mjs","import { registerWeightTool }",'''import { athleteTools } from "./athlete.mjs";
import { registerWeightTool }''')
    patch("mcp/tools.mjs","log, weightLogging,","log, athleteProfile, weightLogging,")
    patch("mcp/tools.mjs","if (weightLogging) registerWeightTool",'''if (athleteProfile) athleteTools({tool,write,requestId,store,principal,db,readGarminRecovery});
  if (weightLogging) registerWeightTool''')
    patch("mcp/oauth.mjs","trainerOAuth({ weightAccess,","trainerOAuth({ athleteAccess, weightAccess,")
    patch("mcp/oauth.mjs",'if (!canUseClient(identity.uid, record.clientId) ||','''if (!canUseClient(identity.uid, record.clientId) ||
            (record.scopes.some(scope=>["profile:read","profile:write","sensitive:read","weights:read"].includes(scope)) &&
             !await athleteAccess?.(identity.uid, record.clientId, tx)) ||''')
    patch("mcp/oauth.mjs",'if (scope === "weights:write"', '''if (scope === "profile:write" && !await athleteAccess?.(uid, record.clientId, tx)) {
      throw new RequestError(403,"forbidden","Athlete editing unavailable.");
    }
    if (scope === "weights:write"''')
    patch("mcp/consent.mjs","const scopeLabels = {",'''const scopeLabels = {
  "profile:read": "Read training goals, experience, availability and coaching preferences",
  "profile:write": "Change training goals and preferences on request",
  "sensitive:read": "Read height, background and optional notes only when shared in Train-r",
  "weights:read": "Read weight and recent trends only when shared in Train-r",''')
    patch("mcp/consent.mjs",'"Body weight":["weights:write"]','''"Athlete profile":["profile:read","profile:write","sensitive:read"],
    "Body weight":["weights:read","weights:write"]''')
    subprocess.run(["npm","pack","--ignore-scripts","--silent","--pack-destination",vendor],cwd=root,check=True)
