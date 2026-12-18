-- A shared Codex app server can supply another tab's REX_BLOCK. Locate a
-- unique active TUI by its conversation ID. Keep all resume arguments and
-- environment variables inside this script. Never return them to the caller.
local wanted = rex.args.conversation
if type(wanted) ~= "string" or wanted == "" then return {} end
local terminal = "com.superlogical.terminal"
local match = nil
local function is_origin(at)
  local process = rex.block.call(terminal, "process", at)
  local fg = process and process.foreground
  if not fg or (fg.name ~= "codex" and fg.name ~= "codex.exe") then return false end
  local resume = rex.block.call(terminal, "program_resume_records", at)
  for _, rec in ipairs((resume or {}).records or {}) do
    if rec.chosen and rec.owner and rec.owner.pid == fg.pid and rec.owner.name == fg.name then
      for _, arg in ipairs(rec.command or {}) do
        if arg == wanted then return true end
      end
    end
  end
  return false
end

local found = rex.call("session.list")
for _, session in ipairs(found.sessions or {}) do
  local attached = rex.session.attach{session_id = session.session_id}
  local view = attached and attached.view
  for _, win in ipairs((view or {}).windows or {}) do
    for _, layer in ipairs(win.layers or {}) do
      for _, block in ipairs(layer.blocks or {}) do
        if block.creator_name == terminal then
          local at = {session_id = session.session_id, block_id = block.block_id}
          if is_origin(at) then
            if match then return {} end
            match = at
          end
        end
      end
    end
  end
end
return match or {}
