import test from "node:test";
import assert from "node:assert/strict";
import { canUseTool, assertToolPermission, assertCapabilityPermission } from "../src/mcp/authorization.mjs";
test("RBAC matrix grants only documented MCP tools", () => {
 const owner={roles:["owner"]}, admin={roles:["admin"]}, member={roles:["member"]}, service={roles:["service"]};
 for(const tool of ["reason","check","search","build","build_from_plan","invoke","status","trace"]){assert.equal(canUseTool(owner,tool),true);assert.equal(canUseTool(admin,tool),true);}
 for(const tool of ["reason","check","search","invoke","status","trace"]) assert.equal(canUseTool(member,tool),true);
 for(const tool of ["build","build_from_plan"]) assert.equal(canUseTool(member,tool),false);
 assert.equal(canUseTool(service,"invoke"),true);
 for(const tool of ["reason","check","search","build","build_from_plan","status","trace"]) assert.equal(canUseTool(service,tool),false);
 assert.equal(canUseTool({roles:[]},"invoke"),false);
});
test("tool permission failures fail closed",()=>{assert.throws(()=>assertToolPermission({roles:["member"]},"build"),e=>e.code==="FORBIDDEN");assert.throws(()=>assertToolPermission({roles:["service"]},"status"),e=>e.code==="FORBIDDEN");});
test("privileged capabilities are rechecked at invocation boundary",()=>{
 assert.throws(()=>assertCapabilityPermission("agentry.adopt",{principal:{roles:["member"]}}),e=>e.code==="FORBIDDEN");
 assert.throws(()=>assertCapabilityPermission("agentry.build_from_plan",{principal:{roles:["service"]}}),e=>e.code==="FORBIDDEN");
 assert.doesNotThrow(()=>assertCapabilityPermission("agentry.adopt",{principal:{roles:["admin"]}}));
 assert.doesNotThrow(()=>assertCapabilityPermission("ordinary.capability",{principal:{roles:["member"]}}));
 assert.throws(()=>assertCapabilityPermission("agentry.future_internal_action",{principal:{roles:["service"]}}),e=>e.code==="FORBIDDEN");
 assert.doesNotThrow(()=>assertCapabilityPermission("agentry.capability_gap",{principal:{roles:["service"]}}));
});

test("service background tasks may use the read-only Agentry discovery capability",()=>{
 assert.doesNotThrow(()=>assertCapabilityPermission("agentry.discover",{principal:{roles:["service"]}}));
});
