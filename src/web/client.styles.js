// Package-local client chunk: the panel stylesheet.
//
// The main bundle loads it with `require.async('./client.styles.js')` and passes
// the shell theme tokens in, so the CSS keeps following the theme while staying
// out of the client.js line budget. The host serves this file at
// /plugins/dsh-baton-loop/client.styles.js?rev=<client.js rev>; an edited sheet
// hot-reloads only after `touch client.js` (AGENTS.md hard rule 0).
window.__ModuleLoader__.load({
  id: 'dsh-baton-loop',
  chunk: 'client.styles.js',
  factory: () => {
    /** The panel's CSS; theme tokens come from the main bundle. */
    function stylesheet(tokens) {
      const { BORDER, SURFACE, RAISED, HOVER, SELECTED, MUTED, TEXT, ACCENT } = tokens
      return `
/* Typography mirrors the shell instead of a private ladder. Steps are the host's
   own: 14/24 body (composer + markdown, riding --dsh-content-font-size from
   Settings → 字号), 14/20 row titles (session list), 13/20 controls (menu items,
   search, buttons), 12/20 meta lines (session list secondary line), 11/17 tags
   (host Tag), 10/16 relative time. Sizes live in the token rule below, which also
   declares the font family; edit them there, not per rule. That rule must list
   every portal root (.wb-panel, .wb-backdrop, .wb-avatar-pop, .wb-avatar-card):
   portalToBody() appends those to document.body, so they are outside .wb-panel and
   their var(--wb-*) lookups would otherwise resolve to nothing. */
.wb-panel,.wb-backdrop,.wb-avatar-pop,.wb-avatar-card{--wb-ui:13px;--wb-ui-lh:20px;--wb-meta:12px;--wb-meta-lh:20px;--wb-tag:11px;--wb-tag-lh:17px;font-family:var(--dsw-font-family);font-size:14px;line-height:20px}
.wb-panel{display:flex;flex-direction:column;height:100%;min-height:0;background:transparent;color:${TEXT}}
.wb-head{display:flex;align-items:center;flex-wrap:wrap;gap:4px 18px;padding:4px 20px;border-bottom:1px solid ${BORDER}}
.wb-head h2{margin:0;font-size:16px;line-height:22px;font-weight:600;overflow-wrap:anywhere;min-width:0}
.wb-head-right{display:flex;align-items:center;gap:8px;margin-left:auto;flex-wrap:wrap;justify-content:flex-end;min-width:0}
.wb-stat{display:inline-flex;align-items:center;gap:3px;font-size:var(--wb-meta);line-height:var(--wb-meta-lh);color:${MUTED};white-space:nowrap;font-variant-numeric:tabular-nums;max-width:100%}
.wb-stat b{color:${TEXT};font-weight:600}
.wb-tabs{display:flex;gap:18px;flex-wrap:wrap;min-width:0}
.wb-tab{padding:9px 2px;border:0;border-bottom:2px solid transparent;background:none;color:${MUTED};font:inherit;font-size:14px;line-height:20px;cursor:pointer;white-space:nowrap}
.wb-tab:hover{color:${TEXT}}
.wb-tab[data-on="true"]{border-bottom-color:${ACCENT};color:${TEXT};font-weight:600}
.wb-toolbar{display:flex;align-items:center;gap:10px;padding:8px 16px 10px;flex-wrap:wrap;border-bottom:1px solid ${BORDER}}
.wb-seg{display:inline-flex;align-items:center;gap:2px;padding:4px;border:0;border-radius:10px;background:${HOVER};min-width:0;overflow:auto;max-width:100%}
.wb-seg-item{flex:none;display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 12px;border:0;border-radius:7px;background:transparent;color:${MUTED};font:inherit;font-size:var(--wb-ui);line-height:20px;font-weight:500;cursor:pointer;white-space:nowrap}
/* The count is a quiet suffix, not a second label: it inherits the item's ink
   (muted, or primary when selected) and only steps down in weight/size. */
.wb-seg-count{font-size:var(--wb-tag);line-height:var(--wb-tag-lh);font-variant-numeric:tabular-nums;opacity:.75}
.wb-seg-item[data-on=true] .wb-seg-count{opacity:.9}
/* The seg track already sits on the hover ink, so an unselected item hover
   paints the same translucent ink again: the two washes stack to roughly
   12–15% ink and read as a darker pill in both themes. Deliberately no
   shadow — the selected pill stays the only raised surface. */
.wb-seg-item:hover{background:${HOVER};color:${TEXT}}
.wb-seg-item[data-on=true]{background:${RAISED};color:${TEXT};box-shadow:var(--dsw-elevation-soft,0 1px 2px rgba(0,0,0,.14))}
.wb-toolbar-end{display:flex;align-items:center;gap:8px;margin-left:auto;min-width:0}
.wb-search-wrap{display:inline-flex;align-items:center;gap:5px;padding:0 8px;border:1px solid ${BORDER};border-radius:8px;background:${SURFACE};color:${MUTED};box-sizing:border-box;min-width:0}
.wb-search-wrap:focus-within{border-color:${ACCENT}}
.wb-search{width:160px;border:0;outline:none;background:transparent;color:${TEXT};font:inherit;font-size:var(--wb-ui);line-height:var(--wb-ui-lh);padding:5px 0;min-width:0}
.wb-search::placeholder{color:${MUTED}}
.wb-viewmenu{position:relative;display:inline-flex}
.wb-viewmenu-btn{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border:0;border-radius:8px;background:transparent;color:${MUTED};cursor:pointer;list-style:none}
.wb-viewmenu-btn::-webkit-details-marker{display:none}
.wb-viewmenu-btn:hover,.wb-viewmenu[open] .wb-viewmenu-btn{background:${HOVER};color:${TEXT}}
.wb-viewmenu-backdrop{position:fixed;inset:0;z-index:59}
.wb-viewmenu-pop{position:absolute;top:100%;right:0;z-index:60;margin-top:4px;min-width:132px;padding:4px;background:${SURFACE};border:1px solid ${BORDER};border-radius:10px;box-shadow:0 10px 28px rgba(0,0,0,.28);box-sizing:border-box}
.wb-viewmenu-item{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;padding:6px 8px;border:0;border-radius:7px;background:transparent;color:${TEXT};font:inherit;font-size:var(--wb-ui);line-height:var(--wb-ui-lh);text-align:left;cursor:pointer}
.wb-viewmenu-item:hover{background:${HOVER}}
.wb-viewmenu-item[data-on=true]{background:${SELECTED};font-weight:600}
.wb-quick{display:inline-flex;align-items:center;margin-right:4px}
.wb-quick-btn{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border:1px solid ${BORDER};border-radius:7px;background:${SURFACE};color:${MUTED};cursor:pointer;padding:0}
.wb-quick-btn:hover{background:${HOVER};color:${TEXT};border-color:${ACCENT}}
.wb-event-group{margin:0}
.wb-event-group>summary{display:flex;align-items:center;gap:7px;cursor:pointer;list-style:none;padding:5px 2px;color:${MUTED};font-size:var(--wb-meta);line-height:var(--wb-meta-lh)}
.wb-event-group>summary::-webkit-details-marker{display:none}
.wb-event-group>summary:hover{color:${TEXT}}
.wb-event-group[open]>summary{color:${TEXT}}
.wb-panel[data-density=compact] .wb-row{padding-top:5px;padding-bottom:5px}
.wb-panel[data-density=compact] .wb-row-meta{margin-top:3px}
.wb-panel[data-density=compact] .wb-row-title{-webkit-line-clamp:1}
.wb-select-wrap{position:relative;display:inline-flex;align-items:center;gap:6px;padding:4px 9px;border:1px solid ${BORDER};border-radius:9px;background:${RAISED};color:${MUTED};font-size:var(--wb-ui);line-height:var(--wb-ui-lh);box-sizing:border-box}
.wb-select-wrap>span{flex:none}
.wb-select-wrap select{appearance:none;-webkit-appearance:none;border:0;background:transparent;color:${TEXT};font:inherit;font-size:var(--wb-ui);line-height:var(--wb-ui-lh);padding:1px 16px 1px 0;cursor:pointer;max-width:220px;min-width:0;text-overflow:ellipsis}
.wb-select-wrap::after{content:'▾';position:absolute;right:7px;pointer-events:none;color:${MUTED};font-size:10px;line-height:16px}
.wb-select-wrap:focus-within{outline:2px solid rgba(88,166,255,.4);outline-offset:1px}
.wb-recent{display:inline-flex;align-items:center;gap:4px;min-width:0}
.wb-recent-item{max-width:132px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:4px 9px;border:1px solid ${BORDER};border-radius:8px;background:transparent;color:${MUTED};font:inherit;font-size:var(--wb-ui);line-height:20px;cursor:pointer;box-sizing:border-box}
.wb-recent-item:hover{background:${HOVER};color:${TEXT}}
.wb-project{position:relative;display:inline-flex;min-width:0}
.wb-project-trigger{display:inline-flex;align-items:center;gap:6px;max-width:230px;padding:4px 9px;border:1px solid ${BORDER};border-radius:9px;background:${RAISED};color:${TEXT};font:inherit;font-size:var(--wb-ui);line-height:20px;cursor:pointer;box-sizing:border-box}
.wb-project-trigger:hover,.wb-project-trigger[aria-expanded=true]{background:${HOVER}}
.wb-project-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.wb-caret{flex:none;color:${MUTED};font-size:10px;line-height:16px}
.wb-project-menu{position:absolute;top:100%;right:0;z-index:60;min-width:210px;padding-top:6px}
.wb-project-menu-inner{max-height:320px;overflow:auto;padding:4px;background:${SURFACE};border:1px solid ${BORDER};border-radius:10px;box-shadow:0 10px 28px rgba(0,0,0,.28);box-sizing:border-box}
.wb-project-item{display:flex;align-items:center;gap:8px;width:100%;padding:6px 8px;border:0;border-radius:7px;background:transparent;color:${TEXT};font:inherit;font-size:var(--wb-ui);line-height:20px;text-align:left;cursor:pointer}
.wb-project-item:hover{background:${HOVER}}
.wb-project-item[data-on=true]{background:${SELECTED};font-weight:600}
.wb-project-item-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wb-project-count{margin-left:auto;color:${MUTED};font-size:var(--wb-meta);line-height:var(--wb-meta-lh);font-weight:400}
.wb-body{flex:1;overflow:hidden;display:flex;min-height:0;padding-top:8px}
.wb-list{container-type:inline-size;flex:none;width:38%;min-width:240px;max-width:calc(100% - 240px);box-sizing:border-box;overflow-y:auto;overflow-x:hidden;padding:0 6px 14px;overscroll-behavior:contain}
.wb-split{flex:none;position:relative;width:9px;margin:0 -4px;cursor:col-resize;touch-action:none}
.wb-split::before{content:'';position:absolute;top:0;bottom:0;left:4px;width:1px;background:${BORDER}}
.wb-split:hover::before,.wb-split:focus-visible::before,.wb-split[data-drag=true]::before{left:3px;width:3px;background:${ACCENT}}
.wb-split:focus-visible{outline:none}
.wb-row{display:block;box-sizing:border-box;width:100%;text-align:left;padding:10px;border:1px solid transparent;border-radius:10px;background:transparent;color:inherit;font:inherit;cursor:pointer;margin-bottom:2px}
.wb-row:hover{background:${HOVER};border-color:${BORDER}}
.wb-row[data-active=true]{background:${SELECTED};border-color:${BORDER};box-shadow:inset 2px 0 0 ${ACCENT}}
.wb-row-title{min-width:0;font-weight:400;font-size:14px;line-height:20px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.wb-row-head{display:flex;align-items:flex-start;gap:9px;min-width:0}
.wb-row-owner{flex:none;display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px}
.wb-row-side{flex:none;display:flex;align-items:center;gap:4px;margin-left:auto;min-height:22px}
.wb-idchip{flex:none;display:inline-flex;align-items:center;padding:0 6px;border:1px solid ${BORDER};border-radius:6px;background:${RAISED};color:${MUTED};font:inherit;font-size:12px;line-height:18px;font-variant-numeric:tabular-nums;white-space:nowrap;cursor:pointer}
.wb-idchip:hover{background:${HOVER};border-color:${ACCENT};color:${TEXT}}
.wb-idchip[data-copied=true]{border-color:${ACCENT};color:${ACCENT}}
.wb-idchip:focus-visible{outline:2px solid ${ACCENT};outline-offset:2px}
/* In the list the id is a quiet, hover-only affordance: the row hover (or
   keyboard focus inside it) reveals it, and only pointing at the chip itself
   highlights it as clickable. */
.wb-row .wb-idchip{border-color:transparent;background:transparent}
.wb-row .wb-idchip:hover{background:${SURFACE};border-color:${ACCENT};color:${TEXT}}
.wb-row .wb-idchip[data-copied=true]{background:${SURFACE};border-color:${ACCENT};color:${ACCENT}}
@media (hover:hover){
.wb-row .wb-assign-wrap,.wb-row .wb-idchip{transition:opacity .12s ease}
.wb-row:not(:hover):not(:focus-within) .wb-assign-wrap{opacity:0;pointer-events:none}
/* Collapse the hidden chip so it never reserves an empty line in the wrapped meta row. */
.wb-row:not(:hover):not(:focus-within) .wb-idchip{width:0;padding:0;border-width:0;overflow:hidden;opacity:0;pointer-events:none}
.wb-row:not(:hover):not(:focus-within) .wb-idchip[data-copied=true]{width:auto;padding:0 6px;border-width:1px;opacity:1;pointer-events:auto}
}
.wb-row-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:5px;font-size:var(--wb-meta);line-height:20px;color:${MUTED};min-width:0}
.wb-meta-item{display:inline-flex;align-items:center;gap:4px;font-variant-numeric:tabular-nums;color:${MUTED};white-space:nowrap}
.wb-meta-item svg{opacity:.7}
.wb-assign-wrap{position:relative;display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;box-sizing:border-box;border:1px dashed ${BORDER};border-radius:50%;color:${MUTED};cursor:pointer;flex:none}
.wb-assign-wrap:hover{border-color:${ACCENT};color:${ACCENT};background:${HOVER}}
.wb-assign-wrap select{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer;margin:0}
.wb-assign-plus{font-size:16px;line-height:1;font-weight:500;pointer-events:none;transform:translateY(-.5px)}
.wb-detail{container-type:inline-size;flex:1;display:flex;flex-direction:column;min-width:0;min-height:0}
.wb-detail-head{flex:none;padding:10px 20px 12px;border-bottom:1px solid ${BORDER};background:transparent}
.wb-title-row{display:flex;align-items:baseline;gap:8px;min-width:0}
.wb-title-row .wb-title{flex:1 1 auto;min-width:0}
.wb-title{font-size:18px;line-height:26px;font-weight:600;margin:4px 0 8px;overflow-wrap:anywhere;color:${TEXT}}
.wb-title-side{flex:none;display:inline-flex;align-items:baseline;gap:5px;min-width:0;color:${MUTED};font-size:var(--wb-meta);line-height:var(--wb-meta-lh);font-variant-numeric:tabular-nums;white-space:nowrap}
.wb-detail-project{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:20ch}
.wb-detail-sep{opacity:.55}
.wb-detail-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:var(--wb-meta);line-height:var(--wb-meta-lh);color:${MUTED};min-width:0}
.wb-more-btn{flex:none;margin-left:auto;display:inline-flex;align-items:center;gap:3px;padding:1px 6px;border:1px solid transparent;border-radius:7px;background:transparent;color:${MUTED};font:inherit;font-size:var(--wb-meta);line-height:var(--wb-meta-lh);cursor:pointer;white-space:nowrap}
.wb-more-btn:hover{background:${HOVER};color:${TEXT}}
.wb-detail-more{flex:1 0 100%;display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;margin-top:2px;padding-top:6px;border-top:1px solid ${BORDER}}
.wb-detail-scroll-wrap{position:relative;flex:1;min-height:0;display:flex;flex-direction:column}
.wb-detail-scroll{flex:1;min-height:0;overflow:auto;padding:14px 20px 20px;overscroll-behavior:contain}
.wb-detail-jump{position:absolute;right:14px;z-index:5;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:1px solid ${BORDER};border-radius:50%;background:${RAISED};color:${MUTED};font:inherit;font-size:12px;line-height:1;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.18)}
.wb-detail-jump[data-edge=top]{bottom:46px}
.wb-detail-jump[data-edge=bottom]{bottom:10px}
.wb-detail-jump:hover{background:${HOVER};color:${TEXT};border-color:${ACCENT}}
.wb-detail-jump:focus-visible{outline:2px solid ${ACCENT};outline-offset:2px}
.wb-detail-body{flex:1;min-height:0;overflow:auto;padding:14px 20px 20px}
.wb-detail-foot{flex:none;border-top:1px solid ${BORDER};padding:10px 16px 12px;background:var(--dsw-alias-bg-base,transparent)}
.wb-table{width:100%;border-collapse:collapse;font-size:var(--wb-ui);line-height:var(--wb-ui-lh);margin:8px 0}
.wb-table th{text-align:left;font-weight:500;color:${MUTED};padding:4px 8px;border-bottom:1px solid ${BORDER}}
.wb-table td{padding:4px 8px;border-bottom:1px solid ${BORDER}}
.wb-pill{display:inline-flex;align-items:center;gap:5px;font-size:var(--wb-tag);line-height:var(--wb-tag-lh);font-weight:500;padding:1px 8px;border-radius:999px;background:${RAISED};color:${MUTED};white-space:nowrap;max-width:100%}
.wb-pill[data-dot=true]::before{content:'';flex:none;width:6px;height:6px;border-radius:50%;background:currentColor;opacity:.9}
.wb-pill[data-tone=neutral]{background:rgba(127,127,127,.14);color:${MUTED}}
.wb-pill[data-tone=info]{background:rgba(88,166,255,.16);color:var(--dsw-alias-state-idle-primary,#3b82f6)}
.wb-pill[data-tone=warn]{background:rgba(210,153,34,.18);color:var(--dsw-alias-state-warn-primary,#b45309)}
.wb-pill[data-tone=danger]{background:rgba(229,83,75,.16);color:var(--dsw-alias-state-error-primary,#dc2626)}
.wb-pill[data-tone=review]{background:rgba(163,113,247,.18);color:var(--dsw-alias-state-review-primary,#7c3aed)}
.wb-pill[data-tone=success]{background:rgba(63,185,80,.16);color:var(--dsw-alias-state-success-primary,#16a34a)}
.wb-pill[data-tone=muted]{background:rgba(127,127,127,.12);color:${MUTED}}
.wb-label{display:inline-flex;align-items:center;gap:4px;font-size:var(--wb-tag);line-height:var(--wb-tag-lh);font-weight:500;padding:1px 7px;border-radius:5px;border:1px solid ${BORDER};color:${MUTED};background:transparent;max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wb-tag{display:inline-flex;align-items:center;gap:3px;font-size:var(--wb-tag);line-height:var(--wb-tag-lh);font-weight:500;padding:1px 7px;border-radius:999px;border:1px dashed ${BORDER};color:${MUTED};max-width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wb-card{border:1px solid ${BORDER};border-radius:10px;padding:12px 14px;margin:12px 0;background:${RAISED}}
.wb-settings{flex:1 1 auto;min-width:0;overflow:auto;padding:14px 18px 28px}
.wb-settings>.wb-card{max-width:760px}
.wb-settings .wb-actions{margin-top:4px}
.wb-settings .wb-settings-scope{margin:10px 0 12px;flex-wrap:wrap}
.wb-field-head{display:flex;align-items:center;gap:6px;min-width:0}
.wb-field-name{font-size:var(--wb-ui);line-height:var(--wb-ui-lh);color:${TEXT};font-weight:500}
.wb-field-help{margin:0;font-size:var(--wb-meta);line-height:var(--wb-meta-lh);color:${MUTED}}
.wb-settings-custom{margin-left:auto}
.wb-reset{flex:none;display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;padding:0;border:0;border-radius:6px;background:transparent;color:${MUTED};font:inherit;font-size:var(--wb-meta);line-height:1;cursor:pointer}
.wb-reset:hover{color:${TEXT};background:${HOVER}}
.wb-check{display:inline-flex;align-items:center;gap:8px;font-size:var(--wb-ui);line-height:var(--wb-ui-lh);color:${TEXT}}
.wb-check input{width:auto;margin:0;padding:0}
.wb-card-title{font-size:var(--wb-ui);line-height:var(--wb-ui-lh);font-weight:600;color:${TEXT};margin:0 0 6px}
.wb-card h3{margin:0 0 4px;font-size:14px;line-height:20px;font-weight:600}
.wb-card p{margin:0 0 8px;font-size:var(--wb-ui);line-height:var(--wb-ui-lh);color:${MUTED}}
.wb-empty{padding:22px;color:${MUTED};font-size:var(--wb-ui);line-height:var(--wb-ui-lh)}
.wb-pick{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;height:100%;padding:24px;color:${MUTED};font-size:var(--wb-ui);line-height:var(--wb-ui-lh);text-align:center}
.wb-body-empty{display:block;overflow:auto}
.wb-empty-card{max-width:560px;margin:34px auto;border:1px dashed ${BORDER};border-radius:12px;padding:18px 20px}
.wb-empty-card h3{margin:0 0 6px;font-size:16px;line-height:22px;color:${TEXT}}
.wb-steps{margin:10px 0 14px;padding-left:18px;font-size:var(--wb-ui);line-height:var(--wb-ui-lh);color:${MUTED}}
.wb-steps li{margin-bottom:5px}
.wb-issue-body{background:${RAISED};padding:14px 16px;margin:0 0 14px;max-width:820px}
.wb-issue-body[data-editable=true]{cursor:text;border-radius:8px}
.wb-issue-body[data-editable=true]:hover{background:${HOVER}}
.wb-issue-body[data-editable=true]:focus-visible{outline:2px solid ${ACCENT};outline-offset:2px}
.wb-issue-edit{display:block;box-sizing:border-box;width:100%;min-height:120px;margin:0 0 10px;padding:12px 14px;border:1px solid ${ACCENT};border-radius:8px;background:${SURFACE};color:${TEXT};font:inherit;font-size:var(--dsh-content-font-size,14px);line-height:calc(24px + var(--dsh-content-font-delta,0px));resize:vertical}
.wb-issue-edit-foot{display:flex;align-items:center;gap:8px;margin:0 0 14px}
.wb-issue-edit-hint{margin-left:auto;color:${MUTED};font-size:var(--wb-meta);line-height:var(--wb-meta-lh)}
.wb-issue-edit-error{margin:0 0 10px;color:var(--dsw-alias-state-error-primary,#dc2626);font-size:var(--wb-meta);line-height:var(--wb-meta-lh)}
.wb-criteria{margin:0 0 14px;max-width:820px}
.wb-criteria-head{display:flex;align-items:center;gap:8px;justify-content:space-between;min-width:0}
.wb-criteria-head .wb-section-title{margin:0 0 6px}
.wb-criteria-list{list-style:none;margin:6px 0 0;padding:0;display:flex;flex-direction:column;gap:4px}
.wb-criteria-row{display:flex;align-items:flex-start;gap:8px;padding:6px 9px;border:1px solid ${BORDER};border-radius:8px;background:${SURFACE};font-size:var(--wb-ui);line-height:var(--wb-ui-lh);color:${TEXT};min-width:0}
.wb-criteria-row[data-status=fail]{border-color:rgba(229,83,75,.35)}
.wb-criteria-row[data-status=missing]{border-color:rgba(210,153,34,.35)}
.wb-criteria-text{flex:1 1 auto;min-width:0;overflow-wrap:anywhere}
.wb-criteria-cmd{display:block;margin-top:2px;color:${MUTED};font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:var(--wb-meta);line-height:var(--wb-meta-lh);overflow-wrap:anywhere}
.wb-criteria-kind{flex:none;color:${MUTED};font-size:var(--wb-meta);line-height:var(--wb-meta-lh);white-space:nowrap}
.wb-criteria-status{flex:none;font-size:var(--wb-meta);line-height:var(--wb-meta-lh);font-weight:600;white-space:nowrap}
.wb-criteria-status[data-status=pass]{color:var(--dsw-alias-state-success-primary,#16a34a)}
.wb-criteria-status[data-status=fail]{color:var(--dsw-alias-state-error-primary,#dc2626)}
.wb-criteria-status[data-status=missing]{color:var(--dsw-alias-state-warn-primary,#b45309)}
.wb-criteria-status[data-status=manual]{color:${MUTED}}
.wb-criteria-list[data-dense=true]{gap:3px}
.wb-criteria-list[data-dense=true] .wb-criteria-row{padding:4px 7px}
.wb-review-criteria{margin:0 0 1px}
.wb-review-criteria .wb-criteria-list{margin-top:0}
.wb-md{font-size:var(--dsh-content-font-size,14px);line-height:calc(24px + var(--dsh-content-font-delta,0px));overflow-wrap:anywhere;color:${TEXT}}
.wb-md>:first-child{margin-top:0}
.wb-md>:last-child{margin-bottom:0}
.wb-md p{margin:0 0 9px}
.wb-md h1,.wb-md h2,.wb-md h3,.wb-md h4,.wb-md h5,.wb-md h6{margin:14px 0 6px;font-weight:700;line-height:1.32;color:${TEXT}}
.wb-md h1{font-size:calc(21px + var(--dsh-content-font-delta,0px));line-height:calc(30px + var(--dsh-content-font-delta,0px))}
.wb-md h2{font-size:calc(19px + var(--dsh-content-font-delta,0px));line-height:calc(28px + var(--dsh-content-font-delta,0px))}
.wb-md h3{font-size:calc(18px + var(--dsh-content-font-delta,0px));line-height:calc(26px + var(--dsh-content-font-delta,0px))}
.wb-md h4,.wb-md h5,.wb-md h6{font-size:var(--dsh-content-font-size,14px);font-weight:600;line-height:calc(24px + var(--dsh-content-font-delta,0px))}
.wb-md ul,.wb-md ol{margin:0 0 9px;padding-left:20px}
.wb-md li{margin:2px 0}
.wb-md code{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:calc(12px + var(--dsh-code-font-delta,0px));line-height:calc(19px + var(--dsh-code-font-delta,0px));background:rgba(127,127,127,.14);padding:1px 5px;border-radius:4px}
.wb-md pre{margin:0 0 10px;padding:10px 12px;border:1px solid ${BORDER};border-radius:8px;background:${SURFACE};overflow:auto}
.wb-md pre code{background:transparent;padding:0;font-size:var(--dsh-code-font-size,11px);line-height:calc(19px + var(--dsh-code-font-delta,0px));white-space:pre}
.wb-md blockquote{margin:0 0 10px;padding:2px 0 2px 12px;border-left:3px solid ${BORDER};color:${MUTED}}
.wb-md hr{border:0;border-top:1px solid ${BORDER};margin:14px 0}
.wb-md a{color:${ACCENT};text-decoration:none}
.wb-md a:hover{text-decoration:underline}
.wb-md table{border-collapse:collapse;margin:0 0 10px;font-size:var(--dsh-content-font-size-secondary,13px);line-height:calc(22px + var(--dsh-content-font-delta-secondary,0px))}
.wb-md th,.wb-md td{border:1px solid ${BORDER};padding:4px 8px;text-align:left}
.wb-section-title{display:flex;align-items:center;gap:8px;margin:16px 0 8px;font-size:var(--wb-meta);line-height:var(--wb-meta-lh);font-weight:600;color:${MUTED}}
.wb-timeline{max-width:820px;display:flex;flex-direction:column;gap:8px}
.wb-comment{border:1px solid ${BORDER};border-radius:10px;background:${SURFACE};padding:10px 12px}
.wb-comment[data-actor=human]{border-left:3px solid var(--dsw-alias-state-idle-primary,#3b82f6)}
.wb-comment[data-actor=agent]{border-left:3px solid var(--dsw-alias-state-success-primary,#16a34a)}
.wb-comment-head{display:flex;align-items:center;gap:6px;font-size:var(--wb-meta);line-height:var(--wb-meta-lh);color:${MUTED};margin-bottom:5px}
.wb-comment-actor{color:${TEXT};font-weight:600}
.wb-comment-link{margin-left:auto;min-width:0}
.wb-session-link{display:inline-flex;align-items:center;gap:4px;max-width:100%;padding:0;border:0;background:none;color:inherit;font:inherit;font-size:inherit;line-height:inherit;cursor:pointer;text-decoration:underline;text-decoration-style:dotted;text-underline-offset:2px;min-width:0}
.wb-session-link:hover{color:${ACCENT};text-decoration-style:solid}
.wb-session-link svg{flex:none;opacity:.65}
.wb-session-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;max-width:34ch}
.wb-pill .wb-session-label{max-width:26ch}
.wb-review-foot{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.wb-review-foot .wb-hint{min-width:0;flex:1 1 180px}
.wb-event{display:flex;align-items:flex-start;gap:8px;padding:3px 2px;font-size:var(--wb-meta);color:${MUTED};line-height:var(--wb-meta-lh)}
.wb-event-icon{flex:none;display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;border-radius:50%;background:${RAISED};color:${MUTED}}
.wb-event-body{min-width:0;display:flex;flex-wrap:wrap;align-items:center;gap:5px}
.wb-event-body b{color:${TEXT};font-weight:600}
.wb-event-body .wb-pill{font-size:var(--wb-tag);padding:0 6px}
.wb-events{flex:1;min-height:0;display:flex;flex-direction:column;padding-top:8px}
.wb-events-bar{flex:none;display:flex;align-items:center;gap:10px;padding:0 16px 8px;flex-wrap:wrap}
.wb-evtotal{color:${MUTED};font-size:var(--wb-meta);line-height:var(--wb-meta-lh);font-variant-numeric:tabular-nums}
.wb-evempty{padding:22px;color:${MUTED};font-size:var(--wb-ui);line-height:var(--wb-ui-lh)}
.wb-evlist{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;padding:0 16px 14px}
/* The tab is a table, not a stack of cards: one grid template (declared by
   .wb-evt-grid) keeps the header and every row on the same columns, so a reader
   scans time → event → source → actor → project → wake instead of re-reading a
   label per row. A <table> cannot be used because each row is a <details> (it
   opens into its payload). Below 860px the grid scrolls sideways rather than
   squeezing the wake column to a sliver. */
.wb-evtable{min-width:860px;border-top:1px solid ${BORDER};border-bottom:1px solid ${BORDER}}
.wb-evt-grid{display:grid;grid-template-columns:76px minmax(150px,1.4fr) 84px minmax(84px,.8fr) minmax(84px,.9fr) minmax(250px,1.7fr) 12px;align-items:center;gap:0 12px;padding:0 10px}
.wb-evt-head{position:sticky;top:0;z-index:1;padding-top:7px;padding-bottom:7px;border-bottom:1px solid ${BORDER};background:${RAISED};color:${MUTED};font-size:var(--wb-meta);line-height:var(--wb-meta-lh);font-weight:500;white-space:nowrap}
.wb-evrow{display:block;border-bottom:1px solid ${BORDER};content-visibility:auto;contain-intrinsic-size:auto 34px}
.wb-evrow:last-of-type{border-bottom:0}
.wb-evsummary{display:grid;padding-top:6px;padding-bottom:6px;cursor:pointer;list-style:none;font-size:var(--wb-meta);line-height:var(--wb-meta-lh);color:${MUTED}}
.wb-evsummary::-webkit-details-marker{display:none}
.wb-evsummary>.wb-pill{justify-self:start}
.wb-evsummary:hover{background:${HOVER}}
.wb-evrow[open]>summary{background:${HOVER}}
.wb-evname{display:flex;align-items:center;gap:6px;min-width:0}
.wb-evtype{color:${TEXT};font-weight:600;font-size:var(--wb-ui);line-height:var(--wb-ui-lh);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wb-evactor{color:${TEXT};min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wb-evproject{color:${MUTED};min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wb-evtime{color:${MUTED};white-space:nowrap;font-variant-numeric:tabular-nums}
.wb-evcell{display:flex;align-items:center;gap:6px;min-width:0;flex-wrap:wrap}
.wb-evt-caret{color:${MUTED};justify-self:end;transition:transform .12s ease}
.wb-evrow[open] .wb-evt-caret{transform:rotate(90deg)}
.wb-evoutcome b{color:${TEXT};font-weight:600}
.wb-evoutcome{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.wb-evt-detail{padding:0 10px 10px 98px;font-size:var(--wb-meta);line-height:var(--wb-meta-lh);color:${MUTED}}
.wb-evt-subject{display:flex;align-items:center;gap:6px;padding-bottom:5px}
.wb-evlabel{color:${MUTED}}
.wb-evpayload{padding-bottom:2px}
.wb-evjson{margin:4px 0 0;padding:8px;max-height:240px;overflow:auto;border-radius:7px;background:${RAISED};color:${TEXT};font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:var(--wb-tag);line-height:var(--wb-tag-lh);white-space:pre-wrap;word-break:break-word}
.wb-evmore{display:flex;justify-content:center;padding:10px 0 4px}
/* Relations tab: definitions, not history. The two diagrams are SVG (fixed
   viewBox, horizontal scroll on narrow panels); every table shares one row grid.
   The matrix is 1 event column + 5 triggers + 5 consumers. */
.wb-flows{flex:1;min-height:0;display:flex;flex-direction:column;padding-top:8px}
.wb-flow-view{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;padding:2px 16px 24px}
.wb-flow-view .wb-subhead{margin:14px 0 6px}
.wb-flow-view .wb-hint{margin:0 0 8px}
.wb-flow-counts{margin:0 0 10px;color:${TEXT};font-size:var(--wb-ui);line-height:var(--wb-ui-lh);font-weight:600;font-variant-numeric:tabular-nums}
.wb-flow-diagram{overflow-x:auto;border:1px solid ${BORDER};border-radius:10px;background:${RAISED};padding:6px 0}
.wb-flow-svg{display:block;width:100%;min-width:840px;height:auto}
.wb-flow-box rect{fill:${SURFACE};stroke:${BORDER};stroke-width:1}
.wb-flow-box[data-dashed=true] rect{fill:transparent;stroke-dasharray:4 3}
.wb-flow-box-name{fill:${TEXT};font-size:var(--wb-meta);font-weight:600}
.wb-flow-box-sub{fill:${MUTED};font-size:var(--wb-tag)}
.wb-flow-edge{fill:none;stroke:${MUTED};stroke-width:1.2}
.wb-flow-edge-dashed{stroke-dasharray:4 3}
.wb-flow-arrowhead{fill:${MUTED}}
.wb-flow-number circle{fill:${RAISED};stroke:${MUTED};stroke-width:1}
.wb-flow-number text{fill:${TEXT};font-size:10px;font-weight:600}
.wb-flow-table{display:flex;flex-direction:column;border:1px solid ${BORDER};border-radius:10px;background:${RAISED};overflow-x:auto}
.wb-flow-row{display:grid;align-items:center;gap:10px;padding:7px 12px;border-top:1px solid ${BORDER};font-size:var(--wb-ui);line-height:var(--wb-ui-lh);color:${MUTED}}
.wb-flow-row:first-child{border-top:0}
.wb-flow-mhead{color:${MUTED};font-weight:500;white-space:nowrap}
.wb-flow-state-table .wb-flow-row{grid-template-columns:minmax(120px,150px) minmax(260px,1.7fr) minmax(160px,1fr);min-width:640px}
.wb-flow-moves .wb-flow-row{grid-template-columns:52px minmax(140px,1fr) minmax(200px,1.5fr) minmax(100px,.7fr) minmax(160px,1fr);min-width:760px}
.wb-flow-event-table .wb-flow-row{grid-template-columns:minmax(160px,1.1fr) minmax(220px,1.5fr) minmax(200px,1.4fr) minmax(140px,.9fr);min-width:780px}
.wb-flow-event{color:${TEXT};font-weight:600;min-width:0}
.wb-flow-wake{min-width:0}
.wb-flow-muted{color:${MUTED};font-weight:400}
.wb-flow-num{font-variant-numeric:tabular-nums;text-align:right;color:${TEXT}}
.wb-flow-states-inline{display:inline-flex;flex-wrap:wrap;gap:4px;min-width:0}
.wb-flow-matrix{display:flex;flex-direction:column;border:1px solid ${BORDER};border-radius:10px;background:${RAISED};overflow-x:auto}
.wb-flow-mrow{display:grid;grid-template-columns:minmax(190px,1.5fr) repeat(10,minmax(44px,.42fr));align-items:center;gap:0 6px;padding:6px 10px;border-top:1px solid ${BORDER};font-size:var(--wb-meta);line-height:var(--wb-meta-lh);min-width:820px}
.wb-flow-mrow:first-child{border-top:0}
.wb-flow-mevent{color:${TEXT};font-weight:600;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wb-flow-mcell{text-align:center;color:${MUTED};font-variant-numeric:tabular-nums}
.wb-flow-mcell[data-group=trigger][data-on=true]{color:var(--dsw-alias-state-idle-primary,#3b82f6);font-weight:600}
.wb-flow-mcell[data-group=consumer][data-on=true]{color:var(--dsw-alias-state-success-primary,#16a34a);font-weight:600}
.wb-flow-mhead .wb-flow-mcell{color:${MUTED};font-size:var(--wb-tag);line-height:var(--wb-tag-lh);white-space:nowrap}
.wb-flow-defs{display:flex;flex-direction:column;border:1px solid ${BORDER};border-radius:10px;background:${RAISED};margin-top:6px}
.wb-flow-def{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px;padding:7px 12px;border-top:1px solid ${BORDER};font-size:var(--wb-ui);line-height:var(--wb-ui-lh)}
.wb-flow-def:first-child{border-top:0}
.wb-flow-def b{color:${TEXT};font-weight:600}
.wb-devtag{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:var(--wb-tag);line-height:var(--wb-tag-lh);color:${MUTED}}
.wb-callout{display:flex;gap:8px;align-items:flex-start;padding:8px 10px;border:1px solid ${BORDER};border-radius:8px;background:${RAISED};font-size:var(--wb-ui);color:${MUTED};margin:0 0 12px;line-height:var(--wb-ui-lh)}
.wb-callout b{color:${TEXT};font-weight:600}
.wb-callout[data-tone=warn]{border-color:rgba(210,153,34,.38);background:rgba(210,153,34,.08)}
/* Loop facts (stages, progress, CI/PR): same tokens as the criteria block; a red
   CI reuses the danger pill colours so a failure reads at a glance. */
.wb-callout[data-tone=danger]{border-color:rgba(229,83,75,.4);background:rgba(229,83,75,.08)}
.wb-callout[data-tone=danger] b{color:var(--dsw-alias-state-error-primary,#dc2626)}
.wb-callout a,.wb-pr-list a,a.wb-pill{color:${ACCENT};text-decoration:none}
.wb-callout a:hover,.wb-pr-list a:hover,a.wb-pill:hover{text-decoration:underline}
.wb-pill[data-tone=stage]{background:${SELECTED};color:${ACCENT}}
.wb-pill-btn{border:0;font-family:inherit;cursor:pointer}
.wb-pill-btn:hover{background:${HOVER};color:${TEXT}}
.wb-loop{margin:0 0 14px;max-width:820px}
.wb-loop>.wb-section-title{margin-top:0}
.wb-loop-row{display:inline-flex;flex-wrap:wrap;align-items:center;gap:4px;margin:0 0 8px}
.wb-callout .wb-loop-row{margin:4px 0 0;display:flex}
.wb-fold>summary{display:flex;align-items:center;gap:8px;cursor:pointer;list-style:none;padding:4px 0;font-size:var(--wb-ui);line-height:var(--wb-ui-lh);color:${TEXT}}
.wb-fold>summary::-webkit-details-marker{display:none}
.wb-fold>summary::before{content:'▸';color:${MUTED};font-size:var(--wb-tag);line-height:var(--wb-tag-lh)}
.wb-fold[open]>summary::before{content:'▾'}
details.wb-loop>summary.wb-section-title{font-size:var(--wb-meta);line-height:var(--wb-meta-lh);color:${MUTED}}
.wb-fold>.wb-md{padding:8px 12px;margin:2px 0 8px;border:1px solid ${BORDER};border-radius:8px;background:${SURFACE}}
.wb-progress{display:grid;grid-template-columns:minmax(56px,auto) 1fr;gap:4px 12px;margin:4px 0 6px}
.wb-progress dt{color:${MUTED};font-size:var(--wb-meta);line-height:var(--wb-meta-lh);padding-top:2px}
.wb-progress dd{margin:0;min-width:0}
.wb-pr-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px;font-size:var(--wb-ui);line-height:var(--wb-ui-lh)}
.wb-pr-list li{display:flex;align-items:center;gap:8px;min-width:0;overflow-wrap:anywhere}
.wb-review-hint[data-kind=passed] b{color:var(--dsw-alias-state-success-primary,#16a34a)}
.wb-review-hint[data-kind=rejected] b{color:var(--dsw-alias-state-error-primary,#dc2626)}
.wb-avatar{flex:none;display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:50%;font-size:12px;font-weight:600;line-height:1;user-select:none}
.wb-actor-dot{flex:none;width:7px;height:7px;border-radius:50%;display:inline-block;background:${MUTED}}
.wb-actor-dot[data-actor=human]{background:var(--dsw-alias-state-idle-primary,#3b82f6)}
.wb-actor-dot[data-actor=agent]{background:var(--dsw-alias-state-success-primary,#16a34a)}
.wb-form{display:flex;flex-direction:column;gap:6px}
.wb-form textarea,.wb-form input,.wb-form select{width:100%;box-sizing:border-box;padding:7px 9px;border-radius:8px;border:1px solid ${BORDER};background:${SURFACE};color:inherit;font:inherit;font-size:var(--wb-ui);line-height:var(--wb-ui-lh);resize:vertical}
.wb-form textarea:focus,.wb-form input:focus{outline:2px solid rgba(88,166,255,.35);outline-offset:0}
.wb-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap;justify-content:flex-end}
.wb-btn{padding:5px 11px;border-radius:7px;border:1px solid ${BORDER};background:${RAISED};color:inherit;font:inherit;font-size:var(--wb-ui);line-height:var(--wb-ui-lh);font-weight:500;cursor:pointer;white-space:nowrap}
.wb-btn:hover{background:${HOVER}}
.wb-btn[data-primary=true]{background:${ACCENT};border-color:transparent;color:#fff}
.wb-btn[data-primary=true]:hover{filter:brightness(1.08)}
.wb-btn[data-tone=muted]{background:transparent;color:${MUTED}}
.wb-btn[data-tone=muted]:hover{color:${TEXT};background:${HOVER}}
.wb-btn[data-tone=danger]{border-color:rgba(229,83,75,.5);color:var(--dsw-alias-state-error-primary,#dc2626)}
.wb-btn[data-tone=success]{border-color:rgba(63,185,80,.5);color:var(--dsw-alias-state-success-primary,#16a34a)}
.wb-btn[data-tone=danger]:hover{background:rgba(229,83,75,.08)}
.wb-btn[data-tone=success]:hover{background:rgba(63,185,80,.08)}
.wb-btn:disabled{opacity:.5;cursor:default}
/* Session-header jump chip. It sits in the conversation header, outside
   .wb-panel, so it carries its own metrics: an accent outline and tinted fill
   make the way back obvious beside the header's plain icon actions, while the
   label stays short (no requirement title) so the clipped seat does not overflow. */
.wb-jump{display:inline-flex;align-items:center;gap:5px;min-height:30px;max-width:100%;min-width:0;box-sizing:border-box;padding:3px 11px;border:1px solid ${ACCENT};border-radius:999px;background:${SELECTED};color:${ACCENT};font:inherit;font-size:12px;line-height:18px;font-weight:600;font-variant-numeric:tabular-nums;cursor:pointer;white-space:nowrap}
.wb-jump:hover{background:${ACCENT};border-color:${ACCENT};color:#fff}
.wb-jump:focus-visible{outline:2px solid ${ACCENT};outline-offset:2px}
.wb-jump svg{flex:none;display:block}
.wb-jump-label{min-width:0;white-space:nowrap}
.wb-btn:disabled[data-tone=danger],.wb-btn:disabled[data-tone=success]{opacity:1;cursor:default}
.wb-merge{margin:0 0 14px;max-width:820px}
.wb-merge-row{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin:0 0 8px;min-width:0}
.wb-merge-reason{font-size:var(--wb-meta);line-height:var(--wb-meta-lh);color:${MUTED};min-width:0;overflow-wrap:anywhere}
.wb-merge-reason[data-tone=danger]{color:var(--dsw-alias-state-error-primary,#dc2626)}
.wb-merge-reason[data-tone=success]{color:var(--dsw-alias-state-success-primary,#16a34a)}
.wb-merge-link{font-size:var(--wb-ui);line-height:var(--wb-ui-lh);color:${ACCENT};text-decoration:none;overflow-wrap:anywhere}
.wb-merge-link:hover{text-decoration:underline}
.wb-hint{font-size:var(--wb-meta);color:${MUTED};line-height:var(--wb-meta-lh);margin:0}
.wb-composer{display:flex;flex-direction:row;align-items:flex-end;gap:8px;border:1px solid ${BORDER};border-radius:10px;background:${SURFACE};padding:8px 10px}
.wb-composer textarea{flex:1 1 auto;width:auto;min-width:0;box-sizing:border-box;border:0;background:transparent;color:${TEXT};font-family:var(--dsw-font-family);font-size:var(--dsh-content-font-size,14px);line-height:calc(24px + var(--dsh-content-font-delta,0px));resize:none;outline:none;min-height:calc(24px + var(--dsh-content-font-delta,0px) + 4px);max-height:160px;padding:2px}
.wb-composer textarea::placeholder{color:${MUTED}}
@media (pointer:coarse){.wb-composer textarea{font-size:max(16px,var(--dsh-content-font-size,14px))}}
.wb-composer-foot{display:flex;align-items:center;flex:none;gap:8px;padding-bottom:1px}
.wb-composer-foot .wb-actions{flex-wrap:nowrap}
.wb-review{display:flex;flex-direction:column;gap:7px;margin-bottom:8px;padding:8px 10px 9px;border:1px solid rgba(210,153,34,.4);border-radius:10px;background:rgba(210,153,34,.07);box-shadow:inset 3px 0 0 rgba(210,153,34,.8)}
.wb-review .wb-composer{border-color:rgba(210,153,34,.28)}
.wb-review-need{flex:none;padding:0 7px;border-radius:999px;background:rgba(210,153,34,.16);color:#8a5a00;font-size:var(--wb-tag);font-weight:600;line-height:var(--wb-tag-lh)}
.wb-review-hint{font-size:var(--wb-meta);color:${MUTED};line-height:var(--wb-meta-lh)}
.wb-review-head{display:flex;align-items:center;gap:6px;font-size:var(--wb-meta);line-height:var(--wb-meta-lh);font-weight:600;color:${TEXT};min-width:0;padding:0 2px}
.wb-role{display:flex;flex-direction:column;gap:2px}
.wb-role-actions{position:sticky;bottom:-20px;z-index:3;margin:8px -20px -20px;padding:10px 20px 12px;border-top:1px solid ${BORDER};background:var(--dsw-alias-bg-base,${SURFACE})}
/* Bot editor — modern settings surface. One raised column of section cards,
   a tight title row (count pill + bulk actions), a profile hero for identity
   and captions that sit with their control. Theme tokens only. */
.wb-role{gap:14px}
.wb-role .wb-card{padding:18px 20px;margin:0;border:1px solid ${BORDER};border-radius:14px;background:${RAISED}}
.wb-role .wb-card-title{font-size:14px;line-height:20px;font-weight:600;letter-spacing:-.01em;color:${TEXT};margin:0 0 6px}
.wb-role .wb-card p{margin:0 0 8px;font-size:var(--wb-ui);line-height:20px;color:${MUTED}}
.wb-role .wb-card .wb-role-lead{max-width:70ch;margin:0 0 14px}
.wb-role .wb-role-sec-head{display:flex;align-items:center;justify-content:space-between;gap:8px 16px;flex-wrap:wrap;margin-bottom:4px}
.wb-role .wb-role-sec-head .wb-card-title{margin:0}
.wb-role .wb-role-sec-title{display:flex;align-items:center;gap:8px;min-width:0}
.wb-role .wb-role-count{display:inline-flex;align-items:center;justify-content:center;min-width:24px;height:20px;padding:0 7px;border-radius:999px;background:${HOVER};color:${MUTED};font-size:var(--wb-tag);line-height:1;font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap}
.wb-role .wb-role-toolbar{display:flex;gap:6px;justify-content:flex-end;margin:0}
.wb-role .wb-role-toolbar .wb-btn,.wb-role .wb-tool-group-head .wb-btn{padding:3px 10px;border-radius:999px;border:1px solid ${BORDER};background:transparent;color:${MUTED};font-size:var(--wb-meta);line-height:20px}
.wb-role .wb-role-toolbar .wb-btn:hover,.wb-role .wb-tool-group-head .wb-btn:hover{background:${HOVER};color:${TEXT}}
.wb-role .wb-role-toolbar .wb-btn[data-tone=muted]{border-color:transparent}
.wb-role .wb-btn{border-radius:8px}
.wb-role .wb-field{margin-bottom:12px;gap:6px}
.wb-role .wb-field>span{font-size:var(--wb-meta);font-weight:500;letter-spacing:.01em;color:${MUTED}}
.wb-role .wb-field input,.wb-role .wb-field select,.wb-role .wb-field textarea{padding:8px 10px;border-radius:9px;border:1px solid ${BORDER};background:${SURFACE};transition:border-color .15s ease,box-shadow .15s ease}
.wb-role .wb-field input:focus,.wb-role .wb-field select:focus,.wb-role .wb-field textarea:focus{outline:none;border-color:${ACCENT};box-shadow:0 0 0 3px rgba(88,166,255,.18)}
.wb-role .wb-field input,.wb-role .wb-field textarea{caret-color:${ACCENT}}
.wb-role .wb-checks .wb-check input[type=checkbox]{accent-color:${ACCENT}}
.wb-role-hero{display:flex;align-items:flex-start;gap:20px;margin:2px 0 10px}
.wb-role-hero-avatar{display:flex;flex-direction:column;align-items:center;gap:6px;flex:none;width:84px}
.wb-role-hero-avatar .wb-avatar-badge{width:18px;height:18px;right:-2px;bottom:-2px}
.wb-role-avatar-change{padding:2px 6px;border:0;background:transparent;color:${ACCENT};font-size:var(--wb-meta);line-height:20px;font-weight:500}
.wb-role-avatar-change:hover{background:${SELECTED};color:${ACCENT}}
.wb-role-hero-fields{display:flex;flex-direction:column;gap:12px;flex:1 1 240px;min-width:0;max-width:360px}
.wb-role-hero-fields .wb-field{margin-bottom:0}
.wb-role-hero-fields input[type=text]{font-size:14px;line-height:22px}
.wb-role-idline{display:flex;align-items:center;gap:8px;min-width:0;margin-top:-6px}
.wb-role-id-label{font-size:var(--wb-tag);line-height:var(--wb-tag-lh);font-weight:500;letter-spacing:.04em;text-transform:uppercase;color:${MUTED}}
.wb-role-id-value{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:var(--wb-meta);line-height:var(--wb-meta-lh);color:${MUTED};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;user-select:all}
.wb-role-attrs{display:flex;align-items:flex-end;flex-wrap:wrap;gap:10px 18px;margin:0 0 14px}
.wb-role-attrs .wb-field.wb-role-scope{margin:0;min-width:220px;max-width:320px}
.wb-role-attrs .wb-role-scope-read{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.wb-role-attrs .wb-role-scope-read .wb-hint{margin:0}
.wb-role-attrs .wb-role-scope .wb-hint,.wb-role-attrs .wb-role-scope-read .wb-hint:last-child{flex:1 0 100%;margin:0;font-size:12px;line-height:18px}
.wb-role-attrs .wb-role-disabled{display:inline-flex;align-items:center;gap:8px;padding:8px 0;margin:0;min-height:38px;box-sizing:border-box;font-size:var(--wb-ui);line-height:var(--wb-ui-lh);color:${TEXT}}
.wb-role-attrs .wb-role-disabled input{width:auto;margin:0;padding:0;accent-color:${ACCENT}}
.wb-role-listfoot{position:sticky;bottom:-14px;z-index:1;margin:10px -6px -14px;padding:10px 6px 14px;border-top:1px solid ${BORDER};background:var(--dsw-alias-bg-base,${SURFACE})}
.wb-role-listfoot .wb-btn{width:100%;padding:8px 12px;border-radius:9px;font-weight:500;color:${ACCENT};border:1px dashed ${BORDER};background:transparent}
.wb-role-listfoot .wb-btn:hover{background:${HOVER};border-style:solid}
.wb-role-pill-off{background:rgba(220,38,38,.12);color:var(--dsw-alias-state-error-primary,#b91c1c)}
.wb-row[data-disabled=true] .wb-role-name{color:${MUTED}}
.wb-role .wb-card .wb-role-avatar-hint{margin:0 0 16px;font-size:12px;line-height:18px}
.wb-role .wb-role-prompt{margin-bottom:0}
.wb-role .wb-role-prompt textarea{min-height:96px;padding:10px 12px;line-height:22px;resize:vertical}
.wb-role .wb-grid.wb-role-capacity{grid-template-columns:minmax(200px,260px) minmax(220px,340px);gap:18px 24px;justify-content:start;align-items:start}
.wb-role-cap{display:flex;flex-direction:column;gap:6px;min-width:0}
.wb-role-cap .wb-field{margin-bottom:0}
.wb-role .wb-card .wb-role-cap .wb-hint{margin:0;font-size:12px;line-height:18px}
.wb-role-divider{height:1px;background:${BORDER};margin:18px 0 14px}
.wb-role .wb-subhead{margin:0 0 8px;font-size:var(--wb-meta);line-height:20px;font-weight:600;letter-spacing:.01em;color:${MUTED}}
.wb-role .wb-role-list li{padding:8px 10px;border-radius:9px;border:1px solid ${BORDER};background:${SURFACE}}
.wb-role .wb-card .wb-role-no-running{margin:0}
.wb-role .wb-tool-group{margin-top:18px}
.wb-role .wb-tool-group-head{margin:0 0 8px;gap:8px}
.wb-role .wb-tool-group-title{font-size:var(--wb-meta);line-height:20px;color:${TEXT};font-weight:600;letter-spacing:.01em}
.wb-role .wb-checks{padding:10px;border-radius:12px;border:1px solid ${BORDER};background:${SURFACE};gap:2px 10px;max-height:280px}
.wb-role .wb-tool-checks{max-height:none;overflow:visible;padding:0;border:0;border-radius:0;background:transparent}
.wb-role .wb-checks .wb-check{padding:5px 8px;border-radius:8px;gap:8px;font-size:var(--wb-ui);line-height:20px}
.wb-role .wb-checks .wb-check[data-on=true]{font-weight:500;color:${TEXT}}
.wb-role .wb-checks .wb-check:hover{background:${HOVER}}
.wb-role .wb-role-actions{margin:2px -20px -20px;padding:12px 20px;border-top:1px solid ${BORDER};background:var(--dsw-alias-bg-base,${SURFACE});box-shadow:0 -8px 20px -16px rgba(0,0,0,.35)}
.wb-role .wb-role-actions .wb-btn{padding:6px 16px}
.wb-role .wb-error{margin:0;padding:10px 12px;border-radius:10px;border:1px solid rgba(220,38,38,.32);background:rgba(220,38,38,.06);font-size:var(--wb-ui);line-height:20px}
.wb-field{display:flex;flex-direction:column;gap:5px;margin-bottom:10px;font-size:var(--wb-meta);line-height:var(--wb-meta-lh);color:${MUTED}}
.wb-field>span{font-size:var(--wb-meta);color:${MUTED}}
.wb-field input,.wb-field select,.wb-field textarea{width:100%;box-sizing:border-box;padding:7px 9px;border-radius:8px;border:1px solid ${BORDER};background:${SURFACE};color:${TEXT};font:inherit;font-size:var(--wb-ui);line-height:var(--wb-ui-lh);resize:vertical}
.wb-field input:focus,.wb-field select:focus,.wb-field textarea:focus{outline:2px solid rgba(88,166,255,.35);outline-offset:0;border-color:${ACCENT}}
.wb-field select{appearance:auto;cursor:pointer}
.wb-field.wb-check{flex-direction:row;align-items:center;gap:8px}
.wb-field.wb-check input{width:auto;margin:0;padding:0}
/* A settings checkbox sits inside a .wb-field: without this the field's
   width:100% input rule stretched the box and squeezed its text to an ellipsis. */
.wb-field .wb-check{display:inline-flex;padding:7px 0;color:${TEXT};font-size:var(--wb-ui);line-height:var(--wb-ui-lh)}
.wb-field .wb-check input{width:auto;flex:none;margin:0;padding:0;border:0}
.wb-field .wb-check>span{white-space:normal}
.wb-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:0 14px}
.wb-subhead{margin:12px 0 6px;font-size:var(--wb-meta);line-height:var(--wb-meta-lh);font-weight:600;color:${TEXT}}
.wb-role-avatar{cursor:default}
.wb-avatar-empty{border:1px dashed ${BORDER};background:transparent}
.wb-avatar-edit{display:flex;align-items:center;gap:10px;margin-bottom:6px}
.wb-avatar-pick{position:relative;flex:none;padding:0;border:0;background:none;cursor:pointer;border-radius:50%;line-height:0}
.wb-avatar-pick:focus-visible{outline:2px solid rgba(88,166,255,.55);outline-offset:2px}
.wb-avatar-badge{position:absolute;right:-3px;bottom:-3px;display:inline-flex;align-items:center;justify-content:center;width:15px;height:15px;border-radius:50%;background:${ACCENT};color:#fff;border:1.5px solid ${SURFACE};box-sizing:border-box}
.wb-avatar-pop-backdrop{position:fixed;inset:0;z-index:1290}
.wb-avatar-pop{position:fixed;z-index:1300;box-sizing:border-box;padding:10px;border:1px solid ${BORDER};border-radius:12px;background:${SURFACE};box-shadow:0 14px 36px rgba(0,0,0,.3);color:${TEXT}}
.wb-avatar-pop-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;font-size:var(--wb-ui);line-height:var(--wb-ui-lh);font-weight:600}
.wb-avatar-grid{display:grid;grid-template-columns:repeat(6,1fr);gap:4px}
.wb-avatar-choice{display:flex;align-items:center;justify-content:center;width:100%;aspect-ratio:1;padding:0;border:1px solid transparent;border-radius:9px;background:transparent;font-size:19px;line-height:1;cursor:pointer}
.wb-avatar-choice:hover{background:${HOVER}}
.wb-avatar-choice[data-on=true]{border-color:${ACCENT};background:rgba(88,166,255,.14)}
.wb-avatar-pop-foot{display:flex;justify-content:flex-end;margin-top:8px;padding-top:8px;border-top:1px solid ${BORDER}}
.wb-avatar-card{position:fixed;z-index:1200;box-sizing:border-box;padding:10px 12px;border:1px solid ${BORDER};border-radius:10px;background:${SURFACE};box-shadow:0 10px 28px rgba(0,0,0,.28);pointer-events:none;color:${TEXT};font-size:var(--wb-meta);line-height:var(--wb-meta-lh)}
.wb-avatar-card-head{display:flex;align-items:center;gap:8px;margin-bottom:6px}
.wb-avatar-card-title{min-width:0}
.wb-avatar-card-title b{display:block;font-size:var(--wb-ui);line-height:var(--wb-ui-lh);font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wb-avatar-card-id{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:var(--wb-tag);line-height:var(--wb-tag-lh);color:${MUTED};overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wb-avatar-card-row{display:flex;gap:10px;justify-content:space-between;font-size:var(--wb-meta);line-height:var(--wb-meta-lh);color:${MUTED}}
.wb-avatar-card-row b{color:${TEXT};font-weight:500;text-align:right;min-width:0;overflow-wrap:anywhere}
.wb-avatar-card-prompt{margin-top:6px;padding-top:6px;border-top:1px solid ${BORDER};color:${MUTED};font-size:var(--wb-meta);line-height:var(--wb-meta-lh);display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden}
.wb-owner{padding-left:2px}
.wb-role-line{flex:1 1 auto;min-width:0;overflow:hidden}
.wb-role-name{display:block;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wb-role-list{list-style:none;margin:0 0 4px;padding:0;display:flex;flex-direction:column;gap:4px}
.wb-role-list li{display:flex;align-items:center;gap:8px;padding:5px 8px;border-radius:7px;background:${SURFACE};border:1px solid ${BORDER};font-size:var(--wb-ui);line-height:var(--wb-ui-lh)}
.wb-role-list-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wb-role-toolbar{display:flex;gap:8px;justify-content:flex-end;margin:6px 0}
.wb-role-toolsearch{display:flex;width:260px;max-width:100%;box-sizing:border-box;margin:2px 0 8px}
.wb-role-toolsearch .wb-search{flex:1 1 auto;width:auto;min-width:0}
.wb-dot{flex:none;width:6px;height:6px;border-radius:50%;background:${MUTED};opacity:.6}
.wb-dot[data-tone=live]{background:var(--dsw-alias-state-success-primary,#16a34a);opacity:1}
.wb-checks{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:4px 10px;max-height:260px;overflow:auto;padding:8px;border:1px solid ${BORDER};border-radius:9px;background:${SURFACE}}
.wb-tool-group{margin-top:10px}
.wb-tool-group-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:2px 0 4px}
.wb-tool-group-title{min-width:0;font-size:var(--wb-meta);line-height:var(--wb-meta-lh);color:${MUTED};font-weight:600}
.wb-tool-checks{max-height:none;overflow:visible;padding:0;border:0;border-radius:0;background:transparent}
.wb-check{display:flex;align-items:center;gap:6px;min-width:0;padding:3px 6px;border-radius:6px;font-size:var(--wb-meta);line-height:var(--wb-meta-lh);color:${MUTED};cursor:pointer}
.wb-check>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wb-check:hover{background:${HOVER}}
.wb-check[data-on=true]{color:${TEXT};font-weight:600}
.wb-check input{cursor:pointer;margin:0}
.wb-notice{margin:8px 16px 0;padding:7px 10px;border-radius:8px;border:1px solid ${BORDER};background:${RAISED};color:${TEXT};font-size:var(--wb-ui);line-height:var(--wb-ui-lh)}
.wb-radio{display:flex;gap:8px;flex-wrap:wrap}
.wb-radio label{display:flex;align-items:flex-start;gap:6px;padding:7px 9px;border:1px solid ${BORDER};border-radius:8px;font-size:var(--wb-meta);line-height:var(--wb-meta-lh);cursor:pointer;flex:1;min-width:180px}
.wb-radio label[data-on=true]{border-color:rgba(88,166,255,.55);background:rgba(88,166,255,.08)}
.wb-radio small{display:block;color:${MUTED};font-size:var(--wb-tag);line-height:var(--wb-tag-lh)}
.wb-error{color:var(--dsw-alias-state-error-primary,#dc2626);padding:8px 16px;font-size:var(--wb-ui);line-height:var(--wb-ui-lh)}
.wb-backdrop{position:fixed;inset:0;z-index:1000;display:flex;justify-content:flex-end;background:rgba(15,23,42,.38);backdrop-filter:blur(2px)}
.wb-drawer{display:flex;flex-direction:column;width:min(520px,94vw);height:100%;box-sizing:border-box;background:var(--dsw-alias-bg-base,#fff);border-left:1px solid ${BORDER};box-shadow:-12px 0 32px rgba(15,23,42,.18);animation:wb-slide .18s ease-out}
.wb-drawer-head{display:flex;align-items:center;gap:8px;padding:14px 20px;border-bottom:1px solid ${BORDER};flex:none}
.wb-drawer-head h3{margin:0;font-size:16px;line-height:22px;font-weight:600}
.wb-drawer-head .wb-btn{margin-left:auto;padding:2px 8px;font-size:16px;line-height:1.2;border-color:transparent;background:transparent;color:${MUTED}}
.wb-drawer-head .wb-btn:hover{background:${HOVER};color:${TEXT}}
.wb-drawer-body{flex:1;min-height:0;overflow:auto;padding:16px 20px;display:flex;flex-direction:column;gap:0}
.wb-drawer-foot{flex:none;display:flex;justify-content:flex-end;gap:8px;padding:12px 20px;border-top:1px solid ${BORDER}}
.wb-drawer .wb-field{margin-bottom:14px}
.wb-drawer .wb-hint{color:${MUTED}}
@keyframes wb-slide{from{transform:translateX(20px);opacity:.5}to{transform:translateX(0);opacity:1}}
.wb-btn:focus-visible,.wb-seg-item:focus-visible,.wb-tab:focus-visible,.wb-row:focus-visible,.wb-assign-wrap:focus-within,.wb-more-btn:focus-visible,.wb-viewmenu-btn:focus-visible,.wb-viewmenu-item:focus-visible{outline:2px solid rgba(88,166,255,.55);outline-offset:1px}
@media (prefers-reduced-motion:reduce){.wb-drawer{animation:none}.wb-row .wb-assign-wrap,.wb-row .wb-idchip{transition:none}}
/* Stage pipeline editor + relation-view stage cards. */
.wb-stages-editor{margin-top:12px}
.wb-stages-json{width:100%;box-sizing:border-box;font-family:var(--dsw-font-mono,ui-monospace,monospace);font-size:var(--wb-meta);line-height:var(--wb-meta-lh);border:1px solid ${BORDER};border-radius:8px;background:${RAISED};color:inherit;padding:8px 10px;resize:vertical}
.wb-stage-card{border:1px solid ${BORDER};border-radius:10px;padding:10px 12px;margin:0 0 10px;background:${RAISED}}
.wb-stage-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:0 0 8px}
.wb-stage-criteria{display:flex;flex-direction:column;gap:4px;margin:6px 0 0}
.wb-stage-criterion{display:flex;align-items:center;gap:6px}
.wb-stage-criterion input{flex:1 1 0;min-width:0}
.wb-stage-criterion-row{display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-size:var(--wb-ui);line-height:var(--wb-ui-lh);color:${MUTED}}
.wb-stage-warn{color:var(--dsw-alias-state-warning-primary,#b45309)}
.wb-stage-flow{display:flex;flex-wrap:wrap;align-items:stretch;gap:6px;margin:0 0 12px}
.wb-stage-flow-card{flex:1 1 180px;min-width:160px;border:1px solid ${BORDER};border-radius:8px;padding:8px 10px;background:${RAISED}}
.wb-stage-flow-head{display:flex;align-items:baseline;justify-content:space-between;gap:6px}
.wb-stage-flow-arrow{align-self:center;color:${MUTED}}
.wb-stage-flow-criteria{margin:4px 0 0;padding-left:18px;font-size:var(--wb-meta);line-height:var(--wb-meta-lh);color:${MUTED}}
.wb-stage-flow-card .wb-hint{margin:2px 0}

@media (max-width:760px){.wb-head{padding:4px 14px}.wb-toolbar{padding-left:14px;padding-right:14px}.wb-detail-head,.wb-detail-scroll{padding-left:14px;padding-right:14px}}
@container (max-width:520px){.wb-detail-project,.wb-detail-sep{display:none}}
@container (max-width:380px){.wb-role-pills{display:none}}
@container (max-width:340px){.wb-owner-name{display:none}}/* ===== 2026-12-19 visual refresh ============================================
   A calm, layered "modern settings" look on top of the host tokens: a pill tab
   track, softer chip tones, hairline cards with one soft elevation, roomier
   type rhythm, and stateful focus/hover rings. Everything below overrides the
   older rules by source order, using the same theme aliases so light and dark
   follow the shell. Keep the older rule literals the tests pin intact. */
.wb-panel,.wb-backdrop,.wb-avatar-pop,.wb-avatar-card{--wb-ring:color-mix(in srgb,${ACCENT} 22%,transparent);--wb-accent-soft:color-mix(in srgb,${ACCENT} 8%,${SURFACE});--wb-wash:color-mix(in srgb,${TEXT} 6%,${SURFACE});--wb-line:color-mix(in srgb,${TEXT} 11%,transparent);--wb-line-soft:color-mix(in srgb,${TEXT} 7%,transparent);--wb-shadow:0 1px 2px rgba(16,24,40,.04),0 10px 30px -22px rgba(16,24,40,.32)}

/* Header: brand mark, pill tab track, quiet actions. */
.wb-head{gap:8px 18px;padding:10px 24px;min-height:56px;box-sizing:border-box;background:${SURFACE}}
.wb-head h2{display:inline-flex;align-items:center;gap:9px;font-size:16px;line-height:22px;font-weight:600;letter-spacing:-.01em;margin:0;white-space:nowrap}
.wb-head h2::before{content:'';flex:none;width:26px;height:26px;border-radius:8px;background:linear-gradient(150deg,color-mix(in srgb,${ACCENT} 72%,#8fb4ff),${ACCENT});box-shadow:0 3px 8px -3px color-mix(in srgb,${ACCENT} 55%,transparent);-webkit-mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='2.4' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M13 2 3 14h9l-1 8 10-12h-9l1-8z'/%3E%3C/svg%3E") center/14px no-repeat;mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='2.4' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M13 2 3 14h9l-1 8 10-12h-9l1-8z'/%3E%3C/svg%3E") center/14px no-repeat}
.wb-tabs{gap:2px;padding:3px;border-radius:11px;background:var(--wb-wash)}
.wb-tab{display:inline-flex;align-items:center;height:30px;padding:0 13px;border:0;border-radius:8px;color:${MUTED};font-size:var(--wb-ui);line-height:20px;font-weight:500;transition:background .15s ease,color .15s ease,box-shadow .15s ease}
.wb-tab:hover{background:${HOVER};color:${TEXT}}
.wb-tab[data-on="true"]{border-bottom-color:transparent;background:${SURFACE};color:${TEXT};font-weight:600;box-shadow:0 1px 2px rgba(16,24,40,.10),0 0 0 1px color-mix(in srgb,${BORDER} 58%,transparent)}
.wb-head-right{gap:8px}
.wb-head .wb-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:32px;padding:0 12px;border-radius:9px}
.wb-head .wb-btn:not([data-primary=true]){background:transparent;border-color:transparent;color:${MUTED}}
.wb-head .wb-btn:not([data-primary=true]):hover{background:${HOVER};color:${TEXT}}
.wb-stat{padding:5px 10px;border-radius:9px;background:var(--wb-wash);gap:2px;font-size:12px;line-height:18px}

/* Toolbar: one quiet control row. */
.wb-toolbar{gap:10px;padding:12px 24px;border-bottom:1px solid ${BORDER}}
.wb-search-wrap{height:34px;padding:0 10px;gap:7px;border:1px solid var(--wb-line);border-radius:10px;background:${SURFACE};transition:border-color .15s ease,box-shadow .15s ease}
.wb-search-wrap:hover{border-color:color-mix(in srgb,${BORDER} 72%,${MUTED})}
.wb-search-wrap:focus-within{border-color:${ACCENT};box-shadow:0 0 0 3px var(--wb-ring)}
.wb-search{padding:0;height:30px;width:208px}
.wb-seg{padding:3px;border-radius:11px;gap:1px;background:var(--wb-wash)}
.wb-seg-item{height:28px;padding:0 10px;border-radius:8px;font-weight:500;transition:background .15s ease,color .15s ease,box-shadow .15s ease}
.wb-seg-item:hover{background:${HOVER};color:${TEXT}}
.wb-seg-item[data-on=true]{background:${SURFACE};color:${TEXT};font-weight:600;box-shadow:0 1px 2px rgba(16,24,40,.12),0 0 0 1px color-mix(in srgb,${BORDER} 55%,transparent)}
.wb-seg-count{font-weight:500;opacity:.68}
.wb-toolbar-end{gap:6px}
.wb-project-trigger,.wb-recent-item{height:32px;border-radius:9px;border-color:transparent;background:var(--wb-wash)}
.wb-project-trigger:hover,.wb-project-trigger[aria-expanded=true]{background:${HOVER}}
.wb-recent-item{height:30px;padding:4px 8px;background:transparent;color:${MUTED}}
.wb-recent-item:hover{background:${HOVER};color:${TEXT}}
.wb-viewmenu-btn{width:32px;height:32px;border-radius:9px}
.wb-project-menu-inner,.wb-viewmenu-pop{border-radius:12px;padding:5px;border-color:${BORDER};box-shadow:0 12px 32px -8px rgba(16,24,40,.25),0 2px 6px rgba(16,24,40,.08)}
.wb-project-item,.wb-viewmenu-item{border-radius:8px;padding:7px 9px}

/* List + rows: soft cards, one accent edge for the selected row. */
.wb-body{padding-top:0}
.wb-list{padding:10px 10px 16px 12px;scrollbar-width:thin;scrollbar-color:color-mix(in srgb,${MUTED} 32%,transparent) transparent}
.wb-row{padding:11px 12px;border-radius:12px;margin-bottom:2px;transition:background .14s ease,border-color .14s ease,box-shadow .14s ease}
.wb-row:hover{background:${HOVER}}
.wb-row[data-active=true]{background:var(--wb-accent-soft);border-color:color-mix(in srgb,${ACCENT} 22%,transparent);box-shadow:inset 3px 0 0 ${ACCENT}}
.wb-row[data-active=true] .wb-row-title{font-weight:500}
.wb-row-head{gap:10px}
.wb-row-meta{gap:7px;margin-top:6px}
.wb-row-title{letter-spacing:-.005em}
.wb-role-line{line-height:18px}
.wb-role-pills{gap:5px}
.wb-label,.wb-tag{border-color:transparent;background:var(--wb-wash);border-radius:6px}
.wb-avatar{box-shadow:inset 0 0 0 1px rgba(16,24,40,.06)}

/* Detail: a readable document column with calmer section headings. */
.wb-detail-head{padding:18px 24px 14px;border-bottom:1px solid ${BORDER}}
.wb-title{font-size:19px;line-height:27px;font-weight:600;letter-spacing:-.012em;margin:0 0 12px}
.wb-title-row{gap:10px}
.wb-detail-meta{gap:6px}
.wb-more-btn{padding:2px 8px;border-radius:8px}
.wb-detail-more{margin-top:6px;padding-top:10px;gap:6px}
.wb-detail-scroll{padding:20px 24px 28px;scrollbar-width:thin;scrollbar-color:color-mix(in srgb,${MUTED} 32%,transparent) transparent}
.wb-detail-scroll .wb-md{max-width:76ch}
.wb-detail-foot{padding:12px 24px 16px;background:${SURFACE}}
.wb-pick{gap:10px;font-size:var(--wb-ui);line-height:20px}
.wb-pick svg{padding:12px;width:20px;height:20px;border-radius:14px;background:${RAISED};box-sizing:content-box}
.wb-section-title{margin:20px 0 8px;font-size:12px;line-height:18px;letter-spacing:.02em;color:${MUTED}}
.wb-issue-body{background:transparent;padding:0;margin:0 0 4px;border-radius:0}
.wb-issue-body[data-editable=true]{border-radius:10px}
.wb-issue-body[data-editable=true]:hover{background:${RAISED}}
.wb-criteria-list{gap:8px;margin-top:8px}
.wb-criteria-row{gap:10px;padding:10px 12px;border-radius:10px;border-color:var(--wb-line);background:${SURFACE}}
.wb-criteria-status{font-size:var(--wb-tag);line-height:18px;padding:1px 8px;border-radius:999px;background:var(--wb-wash);font-weight:500}
.wb-criteria-row[data-status=pass] .wb-criteria-status{color:var(--dsw-alias-state-success-primary,#16a34a)}
.wb-timeline{gap:10px}
.wb-comment{padding:12px 14px;border-radius:12px;border-color:var(--wb-line);background:${SURFACE};box-shadow:0 1px 2px rgba(16,24,40,.03)}
.wb-comment-head{gap:6px;margin-bottom:6px}
.wb-event{padding:4px 2px}
.wb-event-icon{width:22px;height:22px;background:var(--wb-wash)}
.wb-event-group>summary{padding:6px 2px}
.wb-event-body{gap:6px}
.wb-composer{border-radius:12px;padding:10px 12px;border-color:var(--wb-line);background:${SURFACE};transition:border-color .15s ease,box-shadow .15s ease}
.wb-composer:focus-within{border-color:${ACCENT};box-shadow:0 0 0 3px var(--wb-ring)}
.wb-review{border-radius:12px;padding:10px 12px}
.wb-callout{border-radius:12px;padding:10px 12px}
.wb-card{border-radius:14px;padding:14px 16px}
.wb-empty{padding:28px 22px;text-align:center}

/* Form controls: one 10px-radius rhythm and a real focus ring. */
.wb-field{gap:6px;margin-bottom:14px}
.wb-field input,.wb-field select,.wb-field textarea{padding:8px 11px;border-radius:10px;border:1px solid var(--wb-line);background:${SURFACE};line-height:20px;transition:border-color .15s ease,box-shadow .15s ease}
.wb-field input:focus,.wb-field select:focus,.wb-field textarea:focus{outline:none;border-color:${ACCENT};box-shadow:0 0 0 3px var(--wb-ring)}
.wb-field select{appearance:auto}

/* Compose drawer: a real surface with a calm scrim and generous fields. */
.wb-backdrop{background:rgba(15,23,42,.42);backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px)}
.wb-drawer{width:min(560px,94vw);border-left:1px solid ${BORDER};box-shadow:-24px 0 60px -16px rgba(15,23,42,.35);animation:wb-slide .22s cubic-bezier(.2,.8,.2,1)}
.wb-drawer-head{padding:18px 24px 16px;border-bottom:1px solid ${BORDER}}
.wb-drawer-head h3{font-size:16px;line-height:24px;letter-spacing:-.01em}
.wb-drawer-head .wb-btn{width:30px;height:30px;padding:0;border-radius:9px}
.wb-drawer-body{padding:18px 24px 20px}
.wb-drawer-body>.wb-hint:first-child{padding:10px 12px;margin:0 0 18px;border:1px solid var(--wb-line-soft);border-radius:10px;background:var(--wb-wash);line-height:18px}
.wb-drawer .wb-field{margin-bottom:16px}
.wb-drawer .wb-field>span{font-size:12px;font-weight:500;color:${TEXT};letter-spacing:.01em}
.wb-drawer .wb-hint{font-size:12px;line-height:18px}
.wb-drawer-foot{padding:14px 24px 16px;background:${SURFACE}}
.wb-drawer .wb-check{font-size:var(--wb-ui);line-height:20px;color:${TEXT}}

/* Settings: centered cards, two-column field rhythm, check options as rows. */
.wb-settings{padding:24px 28px 48px;scrollbar-width:thin;scrollbar-color:color-mix(in srgb,${MUTED} 32%,transparent) transparent}
.wb-settings>.wb-card{max-width:900px;margin:0 auto 16px;padding:20px 24px;border-radius:16px;background:${SURFACE};border:1px solid var(--wb-line);box-shadow:var(--wb-shadow)}
.wb-settings>.wb-card>.wb-card-title{font-size:16px;line-height:24px;letter-spacing:-.01em;margin-bottom:6px}
.wb-settings .wb-hint{font-size:12px;line-height:18px}
.wb-settings-scope{margin:12px 0 10px}
.wb-settings .wb-grid{grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:16px 22px}
.wb-settings .wb-field{margin-bottom:0;gap:6px}
.wb-settings .wb-field-name{font-size:var(--wb-ui);font-weight:500;color:${TEXT}}
.wb-settings .wb-field-help{font-size:12px;line-height:18px}
.wb-settings .wb-actions{margin-top:20px;padding-top:14px;border-top:1px solid color-mix(in srgb,${BORDER} 55%,transparent)}
.wb-settings .wb-check{display:flex;align-items:center;gap:8px;padding:8px 10px;border:1px solid var(--wb-line-soft);border-radius:10px;background:var(--wb-wash);width:100%;box-sizing:border-box;font-size:var(--wb-ui);line-height:20px;color:${TEXT}}
.wb-settings .wb-check input{accent-color:${ACCENT}}

/* Bots: bordered white cards, a settings-row for ownership, a switch for disabled. */
.wb-role .wb-card{padding:20px 22px;border-radius:16px;border-color:var(--wb-line);background:${SURFACE};box-shadow:var(--wb-shadow)}
.wb-role .wb-card-title{letter-spacing:-.005em}
.wb-role .wb-card .wb-role-lead{font-size:12px;line-height:18px;margin:0 0 6px}
.wb-role .wb-role-attrs{padding:12px 14px;border-radius:12px;background:var(--wb-wash);border:1px solid var(--wb-line-soft);margin:0 0 16px}
.wb-role-attrs .wb-role-disabled input[type=checkbox]{appearance:none;-webkit-appearance:none;flex:none;width:36px;height:21px;padding:0;margin:0;border:0;border-radius:999px;background:color-mix(in srgb,${MUTED} 30%,transparent);position:relative;cursor:pointer;transition:background .16s ease}
.wb-role-attrs .wb-role-disabled input[type=checkbox]::after{content:'';position:absolute;top:2.5px;left:2.5px;width:16px;height:16px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(16,24,40,.25);transition:transform .16s ease}
.wb-role-attrs .wb-role-disabled input[type=checkbox]:checked{background:${ACCENT}}
.wb-role-attrs .wb-role-disabled input[type=checkbox]:checked::after{transform:translateX(15px)}
.wb-role .wb-field input:focus,.wb-role .wb-field select:focus,.wb-role .wb-field textarea:focus{box-shadow:0 0 0 3px var(--wb-ring)}
.wb-role .wb-checks{padding:10px 10px;border-radius:12px;border-color:var(--wb-line-soft);background:var(--wb-wash)}
.wb-role .wb-role-toolsearch .wb-search{height:30px}
.wb-role-listfoot{border-top-color:transparent;background:var(--dsw-alias-bg-base,${SURFACE})}
.wb-role-listfoot .wb-btn{display:flex;align-items:center;justify-content:center;gap:6px;height:38px;border-radius:10px;border:1px solid ${BORDER};background:${SURFACE};color:${TEXT};font-weight:500;box-shadow:0 1px 2px rgba(16,24,40,.05);transition:background .15s ease,border-color .15s ease}
.wb-role-listfoot .wb-btn:hover{background:${HOVER};border-color:color-mix(in srgb,${BORDER} 72%,${MUTED})}
.wb-role-actions{background:color-mix(in srgb,${SURFACE} 94%,transparent);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px)}
.wb-role-attrs .wb-role-scope-read .wb-hint:last-child{margin:0;font-size:12px;line-height:18px}

/* Events: a rounded ledger with a sticky header. */
.wb-events-bar{gap:12px;padding:12px 24px 10px}
.wb-evlist{padding:0 24px 24px;scrollbar-width:thin;scrollbar-color:color-mix(in srgb,${MUTED} 32%,transparent) transparent}
.wb-evtable{min-width:900px;border:1px solid var(--wb-line);border-radius:14px;overflow:clip;background:${SURFACE}}
.wb-evt-grid{gap:0 14px;padding:0 14px}
.wb-evt-head{padding-top:9px;padding-bottom:9px;background:var(--wb-wash)}
.wb-evsummary{padding-top:9px;padding-bottom:9px}
.wb-evrow{contain-intrinsic-size:auto 42px;border-bottom-color:color-mix(in srgb,${BORDER} 60%,transparent)}
.wb-evrow:last-of-type{border-bottom:0}
.wb-evt-detail{padding:4px 14px 14px 112px}
.wb-evjson{border-radius:10px;background:var(--wb-wash)}
.wb-evempty{padding:36px 24px;text-align:center}

/* Relations: lighter diagrams and ledgers, same geometry. */
.wb-flow-view{padding:4px 24px 28px;scrollbar-width:thin;scrollbar-color:color-mix(in srgb,${MUTED} 32%,transparent) transparent}
.wb-flow-diagram{padding:14px 8px;border-radius:14px;border-color:var(--wb-line);background:${SURFACE}}
.wb-flow-table,.wb-flow-defs{border-radius:12px;border-color:var(--wb-line);background:${SURFACE}}
.wb-flow-row,.wb-flow-def{padding:9px 12px;border-top-color:color-mix(in srgb,${BORDER} 60%,transparent)}
.wb-flow-counts{font-size:var(--wb-ui);line-height:20px;font-weight:500;color:${MUTED}}
.wb-flows .wb-events-bar{padding:12px 24px 10px}
.wb-stages-editor{margin-top:0}
.wb-stage-card,.wb-stage-flow-card{border-radius:12px;background:var(--wb-wash)}

/* Motion respects the OS preference. */
.wb-btn,.wb-tab,.wb-seg-item,.wb-row,.wb-field input,.wb-field select,.wb-field textarea,.wb-composer,.wb-search-wrap{transition:background .15s ease,border-color .15s ease,color .15s ease,box-shadow .15s ease}
@media (prefers-reduced-motion:reduce){.wb-btn,.wb-tab,.wb-seg-item,.wb-row,.wb-field input,.wb-field select,.wb-field textarea,.wb-composer,.wb-search-wrap{transition:none}.wb-drawer{animation:none}}
@media (max-width:760px){.wb-head{padding:10px 16px}.wb-toolbar{padding:12px 16px}.wb-detail-head,.wb-detail-scroll,.wb-detail-foot{padding-left:16px;padding-right:16px}.wb-settings{padding:18px 14px 36px}.wb-events-bar{padding-left:16px;padding-right:16px}.wb-evlist{padding-left:16px;padding-right:16px}.wb-flow-view{padding-left:16px;padding-right:16px}}

.wb-head{border-bottom-color:var(--wb-line-soft)}
.wb-toolbar{border-bottom-color:var(--wb-line-soft)}
.wb-detail-head{border-bottom-color:var(--wb-line-soft)}
.wb-detail-foot{border-top-color:var(--wb-line-soft)}
.wb-drawer-head,.wb-drawer-foot{border-color:var(--wb-line-soft)}
.wb-deadletters{flex:none;padding:0 16px 8px;max-height:220px;overflow:auto}
.wb-deadletters .wb-callout{margin-bottom:6px;align-items:center}
.wb-deadletter{flex:1;min-width:0}
`
    }

    /** Stroked 24×24 icon paths for the panel's `Glyph` (no host icon set dependency). */
    const GLYPHS = Object.freeze({
      comment: ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'],
      bolt: ['M13 2 3 14h9l-1 8 10-12h-9l1-8z'],
      tag: ['M20.59 13.41 12 22l-9-9V4a2 2 0 0 1 2-2h9l8.59 8.59a2 2 0 0 1 0 2.82z', 'M7.5 7.5h.01'],
      folder: ['M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z'],
      search: ['M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z', 'M21 21l-4.35-4.35'],
      close: ['M18 6 6 18', 'M6 6l12 12'],
      send: ['m22 2-7 20-4-9-9-4z', 'M22 2 11 13'],
      check: ['M20 6 9 17l-5-5'],
      alert: ['M12 9v4', 'M12 17h.01', 'M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z'],
      clock: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M12 6v6l4 2'],
      branch: ['M6 3v12', 'M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M18 9a9 9 0 0 1-9 9'],
      edit: ['M12 20h9', 'M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z'],
      arrowUp: ['M12 19V5', 'm5 12 7-7 7 7'],
      arrowDown: ['M12 5v14', 'm19 12-7 7-7-7'],
      more: ['M5 12h.01', 'M12 12h.01', 'M19 12h.01'],
    })

    return { stylesheet, GLYPHS }
  },
})
