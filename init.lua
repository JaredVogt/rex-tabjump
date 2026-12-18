-- tabjump: a floating panel that lists every tab in every session and jumps
-- to one the way hop.nvim does: type two characters of its name, then the
-- hint that appears on it.
--
-- Put this folder (or a link to it) at ~/.config/rex/tabjump, and add this
-- to ~/.config/rex/init.lua:
--
--   require("tabjump").setup{}
--
-- Options, with their defaults:
--
--   require("tabjump").setup{
--     key = "cmd+j",                    -- focus Attention or open the picker
--     prefer_web = true,                -- use RexWeb when installed
--     warm_web = true,                  -- keep the local WebKit picker loaded
--     node = nil,                       -- the node that runs src/tabjump.ts (22.18 or later); looked for by default
--     columns = 84,                     -- the panel's width in characters
--     left = 0.25,                      -- its left edge, as a fraction of the window's width
--     top = 0.12,                       -- its top edge, as a fraction of the window's height
--     height = 0.7,                     -- its height, as a fraction of the window's height
--     font_bump = 0,                    -- font size steps above your terminal font; 0 for none
--     web_key = false,                  -- optional separate shortcut for the web picker
--     web_width = 900,                  -- the web panel's width in pixels; 1 or less is a fraction
--                                       -- of the window's width instead
--     dir = nil,                        -- the TabJump checkout; found from this file by default
--     rexweb = "~/Applications/RexWeb.app",  -- where RexWeb is, for the web panel
--     background = nil,                 -- the web panel's background: a picture (.gif .png
--                                       -- .jpg .webp), a video (.mp4 .mov) or a GLSL shader
--                                       -- (.frag .glsl); a path, relative to dir unless it
--                                       -- starts with / or ~. false for none. Left out, it is
--                                       -- background.mp4 or background.gif (etc.) in dir.
--     rex = nil,                        -- the rex command, used to open the panel from a tab on
--                                       -- another host; looked for by default
--   }
--
-- The terminal panel is src/tabjump.ts. The web panel is src/tabjump-web.ts, which
-- serves src/panel.html into a rexweb pane; restyle it by editing that file.

local M = {}

local SHELL = "com.superlogical.terminal.shell"

-- The folder this file is in, which is where the panel's scripts are. Lua
-- reports the file as it was loaded, with "@" in front under stock Lua.
local function own_dir()
  -- Asked about this function, not a stack level: under pcall, level 1 is
  -- pcall itself.
  local ok, info = pcall(debug.getinfo, own_dir, "S")
  local source = ok and type(info) == "table" and info.source or ""
  local dir = tostring(source):gsub("^@", ""):match("^(.*)[/\\][^/\\]*$")
  -- Not loaded from a file with a folder in its path: the usual place.
  return dir or (os.getenv("HOME") .. "/.config/rex/tabjump")
end
local DIR = own_dir()
local HOME = os.getenv("HOME") or ""

local function exists(path)
  local file = io.open(path, "r")
  if file == nil then return false end
  file:close()
  return true
end

-- The node to run the panels with: the first of the usual places that has
-- one, or failing that whichever `node` is on the pane's PATH.
local function find_node()
  for _, path in ipairs{ "/opt/homebrew/bin/node", "/usr/local/bin/node", HOME .. "/.local/bin/node", "/usr/bin/node" } do
    if exists(path) then return path end
  end
  return "node"
end

-- The rex command. Lua asks Rex for most things directly, but from a tab on
-- another host those calls go to that host, and this is the way back to
-- the server on this machine.
local function find_rex()
  local bin = os.getenv("REX_BIN_DIR")
  local places = {
    bin and (bin .. "/rex") or "",
    HOME .. "/Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex",
    "/opt/homebrew/bin/rex",
    "/usr/local/bin/rex",
    HOME .. "/.local/bin/rex",
    "/usr/bin/rex",
  }
  for _, path in ipairs(places) do
    if path ~= "" and exists(path) then return path end
  end
  return "rex"
end

local defaults = {
  key = "cmd+j",
  columns = 84,
  left = 0.25,
  top = 0.12,
  height = 0.7,
  font_bump = 0,
  web_key = false,
  prefer_web = true,
  warm_web = true,
  web_width = 900,
  rexweb = HOME .. "/Applications/RexWeb.app",
}

local TERMINAL = "com.superlogical.terminal"

-- The rect of block `id` in a session view, as { x, y, w, h } window fractions.
local function find_rect(node, id)
  if type(node) ~= "table" then return nil end
  if node.block_id == id and type(node.rect) == "table" then return node.rect end
  for _, child in pairs(node) do
    local rect = find_rect(child, id)
    if rect ~= nil then return rect end
  end
  return nil
end

-- Extrapolate the full terminal grid from a pane's share of the window.
local function window_grid(block_id)
  if block_id == nil then return nil end
  local size = rex.block.call(TERMINAL, "size", { block_id = block_id })
  local view = rex.session.view{}
  if type(size) ~= "table" or type(size.columns) ~= "number" or view == nil then return nil end
  local rect = find_rect(view, block_id)
  if rect == nil or type(rect[3]) ~= "number" or rect[3] <= 0 then return nil end
  local cell = type(size.cell_width_px) == "number" and size.cell_width_px > 0 and size.cell_width_px or 9
  local rows = size.rows and rect[4] and rect[4] > 0 and size.rows / rect[4] or nil
  return size.columns / rect[3], rows, cell, size.cell_height_px
end

-- Display scale (physical px per CSS pt) learned from WebKit, or inferred from
-- Rex's physical cell size on Retina displays before WebKit has measured once.
local function display_scale(cell, cell_height)
  local state = os.getenv("XDG_STATE_HOME")
  if state == nil or state == "" then state = HOME .. "/.local/state" end
  local file = io.open(state .. "/rex-tabjump/display-scale", "r")
  if file ~= nil then
    local n = tonumber(file:read("*l"))
    file:close()
    if n ~= nil and n >= 1 and n <= 4 then return n end
  end
  if cell_height ~= nil and cell_height >= 28 and cell >= 14 then return 2 end
  return 1
end

-- The web panel's width as a fraction of the window. A `web_width` over 1
-- is in CSS points, so the panel stays the same size on a wider window; if
-- the window can't be measured, it gets the old 0.42.
local function web_geometry(opts, block_id)
  local columns, rows, cell, cell_height = window_grid(block_id)
  local scale = display_scale(cell or 9, cell_height)
  local raw_width = columns and columns * cell or nil
  local h_raw = cell_height and cell_height > 0 and cell_height or (20 * scale)
  local raw_pixels = (rows or 46) * h_raw
  local want = opts.web_width
  if want > 1 then
    local total = raw_width and (raw_width / scale)
    want = (total ~= nil and total > 0) and want / total or 0.42
  end
  local w = math.min(0.95, want)
  return {
    left = math.max(0, math.min(opts.left, 1 - w)), want_left = opts.left, top = opts.top,
    width = w, web_width = opts.web_width, height = opts.height, columns = columns, rows = rows,
    pixels = raw_pixels / scale, raw_width = raw_width, raw_pixels = raw_pixels
  }
end

-- Bounds for a panel `columns` characters wide with its left edge at
-- `left`, pulled back in if it would run off the window's right side.
local function bounds(opts, block_id)
  local columns, rows, cell = window_grid(block_id)
  -- Each font bump adds about half a pixel to a character's width.
  local total = columns and columns * cell / (cell + 0.5 * opts.font_bump)
  local w = 0.4
  if total ~= nil and total > 0 then
    w = math.min(0.95, (opts.columns + 2) / total)
  end
  local x = math.max(0, math.min(opts.left, 1 - w))
  return { x, opts.top, w, opts.height }, columns, rows
end

-- Runs the rex command on this machine and returns what it printed as a
-- table, or nil and why not.
local function rex_json(rex_bin, args)
  local argv = { rex_bin }
  for _, arg in ipairs(args) do argv[#argv + 1] = arg end
  local result, err = rex.exec(argv, { timeout = 8 })
  if result == nil then return nil, tostring(err) end
  if not result.ok then return nil, (result.stderr ~= nil and result.stderr ~= "") and result.stderr or "rex failed" end
  local ok, value = pcall(rex.json.decode, result.stdout)
  if not ok or type(value) ~= "table" then return nil, "rex printed something that isn't JSON" end
  return value
end

-- The session on this machine the panel last saw you in, which tabs.ts
-- keeps in a file; nil if it never has.
local function remembered_session()
  local state = os.getenv("XDG_STATE_HOME")
  if state == nil or state == "" then state = HOME .. "/.local/state" end
  local file = io.open(state .. "/rex-tabjump/last-session", "r")
  if file == nil then return nil end
  local id = file:read("*l")
  file:close()
  return id
end

-- A session on this machine to open the panel in: the one the panel last
-- saw you in if it is still there, or failing that one the app that asked
-- has open, or any app's, or any at all.
local function local_session(rex_bin, client_id)
  local sessions = ((rex_json(rex_bin, { "ls", "--json" }) or {}).sessions or {})
  local want = remembered_session()
  for _, session in ipairs(sessions) do
    if want ~= nil and session.session_id == want then return want end
  end
  local found = rex_json(rex_bin, { "client", "ls", "--json" })
  local fallback = nil
  for _, client in ipairs((found or {}).clients or {}) do
    local first = type(client.session_ids) == "table" and client.session_ids[1] or nil
    if first ~= nil then
      if client.client_id == client_id then return first end
      if fallback == nil and type(client.info) == "table" and client.info.kind == "app" then fallback = first end
    end
  end
  if fallback ~= nil then return fallback end
  return sessions[1] and sessions[1].session_id or nil
end

-- Opens the panel's layer, and returns nil or what went wrong.
--
-- A pane runs on its session's host. From a tab on another host that is a
-- machine with no tabjump and maybe no node, so the panel opens in a
-- session on this machine instead and the app is switched to it. The panel
-- is told where it came from, to go back if it closes without a jump.
local function open_layer(rex_bin, ctx, layer)
  if ctx.server == nil then
    local _, err = rex.session.new_layer(layer)
    return err
  end
  local session = local_session(rex_bin, ctx.client_id)
  if session == nil then return "there is no session on this machine to open it in" end
  layer.session_id = session
  local command = layer.layout.block.options.command
  table.insert(command, 2, "TABJUMP_RETURN=" .. tostring(ctx.session_id or ""))
  table.insert(command, 3, "TABJUMP_RETURN_HOST=" .. tostring(ctx.server))
  local _, err = rex_json(rex_bin, { "api", "call", "session.new_layer", rex.json.encode(layer) })
  if err ~= nil then return err end
  -- Run by the app once this action returns. Without an app to ask (a CLI
  -- call, say) the panel is still there, in the session it opened in.
  pcall(rex.client.queue, "session.select", { session_id = session })
  return nil
end

-- Only route the shortcut to an actual listener-owned pane in this tab.
-- A session can contain several tabs and unrelated floating layers.
local function focus_attention(ctx, all_tabs)
  if ctx.server ~= nil then return false end
  local file = io.open(HOME .. "/.local/state/rex-tabjump/attention/panel", "r")
  if not file then return false end
  local id = file:read("*l")
  local web = file:read("*l") == "web"
  file:close()
  if all_tabs and not web then return false end
  if not id or id == "" then return false end
  local view = rex.session.view{}
  if not view then return false end
  for _, win in ipairs(view.windows or {}) do
    if win.window_id == view.active_window_id then
      for _, layer in ipairs(win.layers or {}) do
        if layer.kind ~= "tiled" and not layer.minimized then
          for _, block in ipairs(layer.blocks or {}) do
            if block.block_id == id then
              local _, err = rex.session.focus_block{ block_id = id }
              -- A private control sequence for this exact live Tab Jump
              -- block. Never write to the agent under the panel.
              if not err and web then
                rex.block.call(TERMINAL, "write", {
                  block_id = id, data = all_tabs and "\27[91~" or "\27[92~",
                })
              end
              return err == nil
            end
          end
        end
      end
    end
  end
  return false
end

function M.setup(opts)
  opts = opts or {}
  for k, v in pairs(defaults) do
    if opts[k] == nil then opts[k] = v end
  end
  local dir = opts.dir or DIR
  local SCRIPT = dir .. "/src/tabjump.ts"
  local WEB_SCRIPT = dir .. "/src/tabjump-web.ts"
  M.dir = dir
  if opts.node == nil then opts.node = find_node() end
  local REX = opts.rex or find_rex()
  local rexweb = tostring(opts.rexweb):gsub("^~", HOME)
  local WEB_PANE = rexweb .. "/Contents/Resources/rexweb-pane"
  local REXWEB_CLI = rexweb .. "/Contents/Resources/rexweb"
  -- The web script's TABJUMP_BACKGROUND: an absolute path, "none", or ""
  -- to look in dir.
  local background = ""
  if opts.background == false then
    background = "none"
  elseif type(opts.background) == "string" and opts.background ~= "" then
    background = opts.background:gsub("^~", HOME)
    if background:sub(1, 1) ~= "/" then background = dir .. "/" .. background end
  end
  local has_rexweb = exists(WEB_PANE)
  local graphical = opts.prefer_web and has_rexweb

  -- The config owns the worker. A reload or a config check stops answering
  -- its pings, so a detached worker never needs a login item or a pid file.
  local picker = dir .. "/.build/TabJumpPicker"
  local geometry = { width = opts.web_width, height = opts.height, left = opts.left, top = opts.top }
  local worker, ready
  local function start_picker()
    ready = false
    local handle
    handle = rex.exec.start({ opts.node, WEB_SCRIPT, "--warm", picker, rex.json.encode(geometry) }, {
      stdin = true, detach = true, stderr = false,
      env = {
        REX_BIN_DIR = REX:match("^(.*)/[^/]+$") or false,
        REX_BLOCK = false, REX_SESSION = false, TABJUMP_RETURN = false,
        TABJUMP_REXWEB = REXWEB_CLI,
        TABJUMP_BACKGROUND = background,
      },
      stdout = function(bytes)
        if not handle or handle ~= worker then return end
        if bytes:find("?", 1, true) then handle:write("pong\n") end
        if bytes:find("+", 1, true) then ready = true end
        if bytes:find("-", 1, true) then worker = nil end
      end,
    })
    worker = handle
  end
  if opts.warm_web and (graphical or opts.web_key) and has_rexweb and exists(picker)
      and type(rex.exec) == "table" and rex.exec.start then
    start_picker()
  end

  local function show_picker(ctx)
    if not worker or ctx.server ~= nil or (ctx.origin ~= "key" and ctx.origin ~= "palette")
        or not ctx.block_id or not ctx.client_id or not ctx.session_id then return false end
    if not worker:running() then
      start_picker()
      return false
    end
    if not ready then return false end
    return worker:write(rex.json.encode{
      block = ctx.block_id, session = ctx.session_id, client = ctx.client_id,
    } .. "\n")
  end

  rex.action{
    name = "tabjump_attention",
    title = "Focus Tab Jump Attention",
    category = "Navigation",
    args = { measure = "boolean?" },
    run = function(ctx, args)
      -- Let the listener use the picker's actual origin, including the
      -- horizontal adjustment made for a narrow window. Never take focus
      -- when measuring, even if another alert has just arrived.
      if args and args.measure then
        if graphical then
          local g = web_geometry(opts, ctx.block_id)
          g.web = true
          g.pane = WEB_PANE
          g.cli = REXWEB_CLI
          g.art = dir
          g.background = background
          return g
        end
        local box, columns, rows = bounds(opts, ctx.block_id)
        return { left = box[1], top = box[2], columns = columns, rows = rows }
      end
      focus_attention(ctx)
    end,
  }

  local function open_web(ctx)
    if show_picker(ctx) then return end
    local g = web_geometry(opts, ctx.block_id)
    local err = open_layer(REX, ctx, {
      bounds = { g.left, g.top, g.width, g.height },
      focus = true,
      layout = {
        block = {
          flavor = SHELL,
          label = "Jump to Tab",
          options = {
            command = {
              "/usr/bin/env",
              "TABJUMP_CLIENT=" .. ((ctx.origin ~= "cli" and ctx.client_id) or ""),
              "TABJUMP_PANE=" .. WEB_PANE,
              "TABJUMP_REXWEB=" .. REXWEB_CLI,
              "TABJUMP_BACKGROUND=" .. background,
              opts.node,
              WEB_SCRIPT,
            },
          },
        },
      },
    })
    if err ~= nil then error("tabjump: couldn't open the web panel: " .. tostring(err), 0) end
  end

  rex.action{
    name = "tabjump_open",
    title = "Jump to Tab",
    description = "Focus visible alerts or open the picker for all tabs in all sessions.",
    category = "Navigation",
    keywords = "tab session jump switch go easymotion hop hint navigate",
    run = function(ctx)
      if focus_attention(ctx) then return end
      if graphical then return open_web(ctx) end
      local err = open_layer(REX, ctx, {
        bounds = bounds(opts, ctx.block_id),
        focus = true,
        layout = {
          block = {
            flavor = SHELL,
            label = "Jump to Tab",
            options = {
              command = {
                "/usr/bin/env",
                -- Jump in the app that asked; a CLI caller has no tabs to switch.
                "TABJUMP_CLIENT=" .. ((ctx.origin ~= "cli" and ctx.client_id) or ""),
                "TABJUMP_FONT_BUMP=" .. tostring(opts.font_bump),
                "TABJUMP_REXWEB=" .. REXWEB_CLI,
                opts.node,
                SCRIPT,
              },
            },
          },
        },
      })
      if err ~= nil then error("tabjump: couldn't open the panel: " .. tostring(err), 0) end
    end,
  }

  rex.action{
    name = "tabjump_web_open",
    title = "Jump to Tab (Web)",
    description = "The tab jumper drawn as a web page in a rexweb pane.",
    category = "Navigation",
    keywords = "tab session jump switch go easymotion hop hint navigate web rexweb",
    run = function(ctx)
      if not exists(WEB_PANE) then
        error("tabjump: the web panel needs RexWeb, and there is none at " .. rexweb .. ". Use Jump to Tab instead.", 0)
      end
      if not focus_attention(ctx, true) then open_web(ctx) end
    end,
  }

  if opts.key then
    rex.bind(opts.key, "tabjump_open")
  end
  if opts.web_key and opts.web_key ~= opts.key then
    rex.bind(opts.web_key, "tabjump_web_open")
  end
end

return M
