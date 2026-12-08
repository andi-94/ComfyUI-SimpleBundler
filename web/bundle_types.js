import { app } from "../../scripts/app.js";

const MAX_SLOTS = 64;
const MIN_NODE_WIDTH = 210;
const MIN_NODE_HEIGHT = 40;
const BUNDLE_COLOR = "#FFFFFF";
const PASTE_WINDOW_MS = 400;

const NODE_BUNDLER = "BundleWires";
const NODE_UNBUNDLER = "UnbundleWires";

const DESCRIPTIONS = {
    [NODE_BUNDLER]:
        "Collects multiple inputs of any type into a single white BUNDLE wire. Dynamically expands as inputs are connected, up to 64 inputs.",
    [NODE_UNBUNDLER]:
        "Unpacks a BUNDLE wire back into individual outputs alongside a BUNDLE pass-through output.",
};

let pasteUntil = 0;
let isConfiguring = false;
let settleUntil = 0;
let configSettleTimer = null;
let syncScheduled = false;

const markPaste = () => {
    pasteUntil = performance.now() + PASTE_WINDOW_MS;
};
const isPasting = () => performance.now() <= pasteUntil;
const isSafeToMutateLinks = () => !isConfiguring && performance.now() > settleUntil;
const isBundleType = (t) => typeof t === "string" && t.trim().toUpperCase() === "BUNDLE";

function getGraphs(preferred = null) {
    const out = [];
    const seen = new Set();
    for (const g of [preferred, app.canvas?.graph, app.graph]) {
        if (g && !seen.has(g)) {
            seen.add(g);
            out.push(g);
        }
    }
    return out;
}

function getGraphLinks(graph) {
    if (!graph?.links) return [];
    if (graph.links instanceof Map) return [...graph.links.values()];
    return Array.isArray(graph.links) ? graph.links : Object.values(graph.links);
}

function findLink(graph, linkId) {
    if (linkId == null) return null;
    for (const g of getGraphs(graph)) {
        const links = g?.links;
        if (!links) continue;
        const found = typeof links.get === "function" ? links.get(linkId) : links[linkId];
        if (found) return found;
    }
    return null;
}

function findNode(graph, nodeId) {
    if (nodeId == null) return null;
    for (const g of getGraphs(graph)) {
        const found = g?.getNodeById?.(nodeId);
        if (found) return found;
    }
    return null;
}

function getSlotLinkIds(slot) {
    if (!slot?.links) return [];
    const raw = Array.isArray(slot.links)
        ? slot.links
        : slot.links instanceof Set
            ? [...slot.links]
            : [];
    return raw.filter((id) => id != null);
}

function walkAllNodes(rootGraph, visit, visited = new Set()) {
    if (!rootGraph || visited.has(rootGraph)) return;
    visited.add(rootGraph);
    for (const node of rootGraph._nodes || rootGraph.nodes || []) {
        if (!node) continue;
        visit(node, rootGraph);
        if (node.subgraph) walkAllNodes(node.subgraph, visit, visited);
    }
}

function isReroute(node) {
    if (!node) return false;
    if (node.isReroute) return true;
    const cls = String(node.type || node.comfyClass || node.constructor?.name || "");
    return cls === "Reroute" || cls.includes("Reroute");
}

function isSubgraphBoundary(node, link, kind) {
    if (kind === "in") {
        if (link && (link.origin_id === -10 || link.origin_id === "-10")) return true;
        if (node && (node.id === -10 || node.id === "-10")) return true;
        return String(node?.type || node?.comfyClass || "").includes("SubgraphInput");
    }
    if (link && (link.target_id === -20 || link.target_id === "-20")) return true;
    if (node && (node.id === -20 || node.id === "-20")) return true;
    return String(node?.type || node?.comfyClass || "").includes("SubgraphOutput");
}

function findSubgraphOwner(subgraph) {
    if (!subgraph) return null;
    if (subgraph.subgraphNode) return subgraph.subgraphNode;
    if (subgraph.subgraph_node) return subgraph.subgraph_node;
    let owner = null;
    for (const g of getGraphs()) {
        walkAllNodes(g, (n) => {
            if (!owner && n.subgraph === subgraph) owner = n;
        });
        if (owner) break;
    }
    return owner;
}

function matchSlotIndex(slots, candidate, fallback) {
    if (!Array.isArray(slots) || !candidate) return fallback;
    if (candidate.id != null) {
        const idx = slots.findIndex((s) => s.id === candidate.id);
        if (idx !== -1) return idx;
    }
    if (candidate.name != null) {
        const target = String(candidate.name).toLowerCase();
        const idx = slots.findIndex((s) => String(s.name || "").toLowerCase() === target);
        if (idx !== -1) return idx;
    }
    return fallback;
}

function isGenericSlotName(val) {
    return typeof val !== "string" || val.trim() === "" || /^(output|input)_\d+$/i.test(val.trim());
}

function extractLabelFromSlot(slot) {
    if (!slot) return null;
    if (!isGenericSlotName(slot.label)) return slot.label.trim();
    if (!isGenericSlotName(slot.name)) return slot.name.trim();
    return null;
}

function traceUpstream(node, inputIdx, visited = new Set()) {
    if (!node) return null;
    const graph = node.graph || app.canvas?.graph || app.graph;
    const key = `${graph?.id ?? "root"}:${node.id}:in:${inputIdx}`;
    if (visited.has(key)) return null;
    visited.add(key);

    const slot = node.inputs?.[inputIdx];
    if (!slot || slot.link == null) return null;

    const link = findLink(graph, slot.link);
    if (!link) return null;

    const origin = findNode(graph, link.origin_id);

    if (isSubgraphBoundary(origin, link, "in")) {
        const sg = origin?.graph || graph;
        const sgNode = findSubgraphOwner(sg);
        if (!sgNode) return null;
        const sgSlot = sg?.inputs?.[link.origin_slot];
        const parentIdx = sgSlot && Array.isArray(sgNode.inputs)
            ? matchSlotIndex(sgNode.inputs, sgSlot, link.origin_slot)
            : link.origin_slot;
        const parentInputSlot = sgNode.inputs?.[parentIdx] || sgSlot || null;
        const up = traceUpstream(sgNode, parentIdx, visited);
        if (!up) return null;
        return {
            ...up,
            boundarySlot: up.boundarySlot || parentInputSlot,
        };
    }

    if (!origin) return null;
    if (isReroute(origin)) return traceUpstream(origin, 0, visited);

    const outSlot = origin.outputs?.[link.origin_slot] || null;
    if (origin.subgraph) {
        const innerSg = origin.subgraph;
        const innerSgSlot = innerSg.outputs?.[link.origin_slot];
        const innerIdx = innerSgSlot && Array.isArray(innerSg.outputs)
            ? matchSlotIndex(innerSg.outputs, innerSgSlot, link.origin_slot)
            : link.origin_slot;

        for (const sn of innerSg._nodes || innerSg.nodes || []) {
            if (!Array.isArray(sn.outputs)) continue;
            for (let oi = 0; oi < sn.outputs.length; oi++) {
                for (const lid of getSlotLinkIds(sn.outputs[oi])) {
                    const slink = findLink(innerSg, lid);
                    if (!slink) continue;
                    const tnode = findNode(innerSg, slink.target_id);
                    if (!isSubgraphBoundary(tnode, slink, "out")) continue;
                    if (slink.target_slot === innerIdx || slink.target_slot === link.origin_slot) {
                        if (isReroute(sn)) {
                            const up = traceUpstream(sn, 0, new Set(visited));
                            if (up) return { ...up, boundarySlot: up.boundarySlot || outSlot };
                        }
                        return { node: sn, slotIndex: oi, boundarySlot: outSlot };
                    }
                }
            }
        }
    }

    return { node: origin, slotIndex: link.origin_slot, boundarySlot: outSlot };
}

function formatLabel(raw, fallback, uppercase) {
    const str = raw != null ? String(raw).trim() : "";
    const cleaned = (str || fallback).replace(/\s+/g, "_");
    return uppercase ? cleaned.toUpperCase() : cleaned.toLowerCase();
}

function getUpstreamInfo(node, inputIdx) {
    const traced = traceUpstream(node, inputIdx);
    if (!traced) return { type: "*", name: null };

    const outSlot = traced.node?.outputs?.[traced.slotIndex];
    const bSlot = traced.boundarySlot;
    if (!outSlot && !bSlot) return { type: "*", name: null };

    const rawType = outSlot?.type ?? bSlot?.type;
    const type = !rawType || rawType === "*" ? "*" : String(rawType).trim();

    const candidates = [
        extractLabelFromSlot(outSlot),
        extractLabelFromSlot(bSlot),
        outSlot?.label,
        bSlot?.label,
        outSlot?.name,
        bSlot?.name,
    ].filter((v) => typeof v === "string" && v.trim() !== "");

    const nonType = candidates.find(
        (c) => type === "*" || c.trim().toLowerCase() !== type.toLowerCase()
    );
    const name = (nonType || candidates[0] || (type !== "*" ? type : "")).trim() || null;
    return { type, name };
}

function applyWildcardStyle(slot) {
    if (!slot) return;
    slot.type = "*";
    const color = LGraphCanvas?.link_type_colors?.["*"] || app.canvas?.default_connection_color_byType?.["*"];
    if (color) {
        slot.color_on = color;
        slot.color_off = color;
    } else {
        delete slot.color_on;
        delete slot.color_off;
    }
}

function applyBundleStyle(slot) {
    if (!slot) return;
    slot.color_on = BUNDLE_COLOR;
    slot.color_off = BUNDLE_COLOR;
}

function registerBundleColor() {
    if (typeof LGraphCanvas !== "undefined" && LGraphCanvas.link_type_colors) {
        LGraphCanvas.link_type_colors.BUNDLE = BUNDLE_COLOR;
    }
    if (app?.canvas?.default_connection_color_byType) {
        app.canvas.default_connection_color_byType.BUNDLE = BUNDLE_COLOR;
    }
    if (app?.canvas?.default_link_color_by_type) {
        app.canvas.default_link_color_by_type.BUNDLE = BUNDLE_COLOR;
    }
}

function colorBundleLinks(graph) {
    if (!graph) return;
    for (const link of getGraphLinks(graph)) {
        if (!link) continue;
        const origin = findNode(graph, link.origin_id);
        const target = findNode(graph, link.target_id);
        const oSlot = origin?.outputs?.[link.origin_slot];
        const tSlot = target?.inputs?.[link.target_slot];
        const rerouteSrc = isReroute(origin) ? traceUpstream(origin, 0) : null;
        const rerouteSlot = rerouteSrc?.node?.outputs?.[rerouteSrc?.slotIndex];

        if (
            isBundleType(link.type) ||
            isBundleType(oSlot?.type) ||
            isBundleType(tSlot?.type) ||
            isBundleType(rerouteSlot?.type)
        ) {
            link.color = BUNDLE_COLOR;
        }
    }
}

function ceilTo10(value) {
    return Math.ceil((Number(value) || 0) / 10) * 10;
}

function fitNodeSize(node, allowShrink = false) {
    if (!node || typeof node.computeSize !== "function" || typeof node.setSize !== "function") {
        return;
    }
    const apply = () => {
        const req = node.computeSize();
        if (!Array.isArray(req) || req.length < 2) return;
        const curW = typeof node.size?.[0] === "number" ? node.size[0] : MIN_NODE_WIDTH;
        const curH = typeof node.size?.[1] === "number" ? node.size[1] : MIN_NODE_HEIGHT;
        const nextW = ceilTo10(Math.max(MIN_NODE_WIDTH, curW, req[0] || 0));
        const nextH = ceilTo10(Math.max(MIN_NODE_HEIGHT, allowShrink ? (req[1] || 0) : Math.max(curH, req[1] || 0)));
        if (nextW !== curW || nextH !== curH) {
            node.setSize([nextW, nextH]);
        }
        (node.graph || app.canvas?.graph || app.graph)?.setDirtyCanvas?.(true, true);
    };
    apply();
    requestAnimationFrame(apply);
}

function makePassThroughSlot(label = "BUNDLE", links = []) {
    const clean = (typeof label === "string" && label.trim()) ? label.trim() : "BUNDLE";
    return {
        name: "BUNDLE",
        label: clean,
        type: "BUNDLE",
        links: [...links],
        _bundleItemIndex: -1,
        color_on: BUNDLE_COLOR,
        color_off: BUNDLE_COLOR,
    };
}

function applyBundleInputLabel(node, bundleLabel) {
    const inputSlot = node?.inputs?.[0];
    if (!inputSlot) return;
    const clean = (typeof bundleLabel === "string" && bundleLabel.trim()) ? bundleLabel.trim() : "bundle";
    const lower = clean.toLowerCase();
    inputSlot.name = "bundle";
    inputSlot.label = lower;
    applyBundleStyle(inputSlot);
}

function getBundlerLabel(bundler) {
    const out = bundler?.outputs?.[0];
    const propLabel = typeof bundler?.properties?.customOutputLabel === "string"
        ? bundler.properties.customOutputLabel.trim()
        : "";
    const cur = typeof out?.label === "string" ? out.label.trim() : "";
    if (cur && cur !== "BUNDLE" && !/^output_\d+$/i.test(cur)) {
        return cur;
    }
    return propLabel || "BUNDLE";
}

/* ---------------- BUNDLER ---------------- */

function syncBundlerInputs(bundler) {
    bundler.inputs = bundler.inputs || [];
    if (bundler.inputs.length === 0) bundler.addInput("input_1", "*");

    while (bundler.inputs.length < MAX_SLOTS) {
        const last = bundler.inputs[bundler.inputs.length - 1];
        if (last?.link != null) {
            bundler.addInput(`input_${bundler.inputs.length + 1}`, "*");
        } else {
            break;
        }
    }

    while (bundler.inputs.length > 1) {
        const lastIdx = bundler.inputs.length - 1;
        const prevIdx = bundler.inputs.length - 2;
        if (bundler.inputs[lastIdx]?.link == null && bundler.inputs[prevIdx]?.link == null) {
            bundler.removeInput(lastIdx);
        } else {
            break;
        }
    }
}

function syncBundlerOutput(bundler) {
    const out = bundler?.outputs?.[0];
    if (!out) return;
    bundler.properties = bundler.properties || {};
    const cur = typeof out.label === "string" ? out.label.trim() : "";
    if (cur && cur !== "BUNDLE" && !/^output_\d+$/i.test(cur)) {
        bundler.properties.customOutputLabel = cur;
    } else if (cur === "BUNDLE") {
        delete bundler.properties.customOutputLabel;
    }
    out.type = "BUNDLE";
    out.label = bundler.properties.customOutputLabel || "BUNDLE";
    applyBundleStyle(out);
}

function computeBundlerState(bundler) {
    const metaMap = {};
    const items = [];

    for (let i = 0; i < bundler.inputs.length; i++) {
        const slot = bundler.inputs[i];
        const connected = Boolean(slot && slot.link != null);
        const info = connected ? getUpstreamInfo(bundler, i) : { type: "*", name: null };

        slot.name = `input_${i + 1}`;
        slot.label = formatLabel(info.name, `input_${i + 1}`, false);
        applyWildcardStyle(slot);

        if (info.name) {
            metaMap[`input_${i + 1}`] = formatLabel(info.name, `input_${i + 1}`, false);
        }
        if (connected) {
            items.push({ type: info.type, name: info.name });
        }
    }

    bundler.properties = bundler.properties || {};
    bundler.properties.wireMeta = metaMap;
    const widget = bundler.widgets?.find((w) => w.name === "wire_meta");
    if (widget) widget.value = JSON.stringify(metaMap);

    return {
        items: items.length > 0 ? items : [{ type: "*", name: null }],
        bundleLabel: getBundlerLabel(bundler),
    };
}

function syncBundler(bundler) {
    if (!bundler || bundler.comfyClass !== NODE_BUNDLER) return;
    syncBundlerOutput(bundler);
    syncBundlerInputs(bundler);
    computeBundlerState(bundler);
    fitNodeSize(bundler, false);
}

/* ---------------- UNBUNDLER ---------------- */

function syncActiveIndicesWidget(node, activeIndices) {
    const widget = node?.widgets?.find((w) => w.name === "active_item_indices");
    if (!widget) return;
    widget.value = Array.isArray(activeIndices) ? JSON.stringify(activeIndices) : "";
    widget.hidden = true;
    widget.computeSize = () => [0, -4];
}

function getConnectedBundlerInputIdx(bundler, ordinal) {
    if (!bundler || !Array.isArray(bundler.inputs)) return -1;
    let seen = 0;
    for (let i = 0; i < bundler.inputs.length; i++) {
        if (bundler.inputs[i]?.link != null) {
            if (seen === ordinal) return i;
            seen += 1;
        }
    }
    return -1;
}

function resolveOriginBundler(node, outSlotIdx = 0, visited = new Set()) {
    if (!node) return null;
    const graph = node.graph || app.canvas?.graph || app.graph;
    const key = `${graph?.id ?? "root"}:${node.id}:out:${outSlotIdx}`;
    if (visited.has(key)) return null;
    const nextVisited = new Set(visited);
    nextVisited.add(key);

    if (node.comfyClass === NODE_BUNDLER) {
        if (!outSlotIdx) return node;
        const slot = node.outputs?.[outSlotIdx];
        const ord = typeof slot?._bundleItemIndex === "number" ? slot._bundleItemIndex : outSlotIdx - 1;
        const inIdx = getConnectedBundlerInputIdx(node, ord);
        if (inIdx === -1) return null;
        const up = traceUpstream(node, inIdx, nextVisited);
        return up?.node ? resolveOriginBundler(up.node, up.slotIndex, nextVisited) : null;
    }

    if (node.comfyClass === NODE_UNBUNDLER) {
        const up = traceUpstream(node, 0, nextVisited);
        if (!up?.node) return null;
        if (outSlotIdx === 0) {
            return resolveOriginBundler(up.node, up.slotIndex, nextVisited);
        }
        const srcBundler = resolveOriginBundler(up.node, up.slotIndex, nextVisited);
        if (!srcBundler || srcBundler.comfyClass !== NODE_BUNDLER) return null;
        const slot = node.outputs?.[outSlotIdx];
        const ord = typeof slot?._bundleItemIndex === "number" ? slot._bundleItemIndex : outSlotIdx - 1;
        const inIdx = getConnectedBundlerInputIdx(srcBundler, ord);
        if (inIdx === -1) return null;
        const nested = traceUpstream(srcBundler, inIdx, nextVisited);
        return nested?.node ? resolveOriginBundler(nested.node, nested.slotIndex, nextVisited) : null;
    }

    return null;
}

function resolveUpstreamBundle(unbundler, visited = new Set()) {
    if (!unbundler) return null;
    const graph = unbundler.graph || app.canvas?.graph || app.graph;
    const key = `${graph?.id ?? "root"}:${unbundler.id}`;
    if (visited.has(key)) return null;
    const nextVisited = new Set(visited);
    nextVisited.add(key);

    const up = traceUpstream(unbundler, 0, nextVisited);
    if (!up?.node) return null;

    const boundaryLabel = extractLabelFromSlot(up.boundarySlot);

    if (up.node.comfyClass === NODE_BUNDLER) {
        syncBundlerInputs(up.node);
        const state = computeBundlerState(up.node);
        return {
            items: state.items,
            bundleLabel: boundaryLabel || state.bundleLabel,
        };
    }

    if (up.node.comfyClass === NODE_UNBUNDLER) {
        const srcBundler = resolveOriginBundler(up.node, up.slotIndex, nextVisited);
        const parentLabel =
            up.node.properties?.bundleLabel ||
            extractLabelFromSlot(up.node.outputs?.[up.slotIndex]) ||
            null;
        if (srcBundler?.comfyClass === NODE_BUNDLER) {
            syncBundlerInputs(srcBundler);
            const state = computeBundlerState(srcBundler);
            return {
                items: state.items,
                bundleLabel: boundaryLabel || (parentLabel && parentLabel !== "BUNDLE" ? parentLabel : state.bundleLabel),
            };
        }
        if (Array.isArray(up.node.properties?.wireItems) && up.node.properties.wireItems.length > 0) {
            return {
                items: up.node.properties.wireItems,
                bundleLabel: boundaryLabel || parentLabel || "BUNDLE",
            };
        }
    }

    if (boundaryLabel) {
        return { items: null, bundleLabel: boundaryLabel };
    }
    return null;
}

function sanitizeCustomLabels(rawLabels, items) {
    if (!rawLabels || typeof rawLabels !== "object") return {};
    const autoSet = new Set(
        items.map((item, idx) => formatLabel(item?.name, `output_${idx + 1}`, true))
    );
    const cleaned = {};
    for (const [key, val] of Object.entries(rawLabels)) {
        const idx = Number(key);
        if (!Number.isInteger(idx) || idx < 0 || idx >= items.length || typeof val !== "string") continue;
        const trimmed = val.trim();
        if (!trimmed) continue;
        const upper = trimmed.toUpperCase();
        const isBundleItem = isBundleType(items[idx]?.type);
        if (!isBundleItem && upper === "BUNDLE") continue;
        if (autoSet.has(upper) && upper !== formatLabel(items[idx]?.name, `output_${idx + 1}`, true)) {
            continue;
        }
        cleaned[idx] = trimmed;
    }
    return cleaned;
}

/**
 * Captures each link's bundle item index (-1 = pass-through, 0..N-1 = item index)
 * BEFORE `node.outputs` is modified, using `_bundleItemIndex` first and falling
 * back to `slotIdx - 1` (or persisted `_linkItemMap`).
 */
function collectLinksByBundleItem(node, graph, prevOutputs) {
    const passLinks = new Set();
    const byItem = new Map();
    const assignedLinks = new Set();

    const storedMap =
        node.properties?._linkItemMap && typeof node.properties._linkItemMap === "object"
            ? node.properties._linkItemMap
            : {};
    const nextMap = {};

    const getItemIdxForSlot = (slotIdx) => {
        if (slotIdx === 0) return -1;
        const slot = prevOutputs[slotIdx];
        if (typeof slot?._bundleItemIndex === "number") {
            return slot._bundleItemIndex;
        }
        return slotIdx - 1;
    };

    const assign = (linkId, fallbackSlotIdx) => {
        if (linkId == null || assignedLinks.has(linkId)) return;
        const link = findLink(graph, linkId);
        if (!link || String(link.origin_id) !== String(node.id)) return;

        assignedLinks.add(linkId);
        const mapped = storedMap[String(linkId)];
        const itemIdx =
            typeof mapped === "number" && Number.isInteger(mapped)
                ? mapped
                : getItemIdxForSlot(fallbackSlotIdx);

        nextMap[String(linkId)] = itemIdx;
        if (itemIdx === -1) {
            passLinks.add(linkId);
        } else if (itemIdx >= 0) {
            if (!byItem.has(itemIdx)) byItem.set(itemIdx, new Set());
            byItem.get(itemIdx).add(linkId);
        }
    };

    for (let slotIdx = 0; slotIdx < prevOutputs.length; slotIdx++) {
        for (const linkId of getSlotLinkIds(prevOutputs[slotIdx])) {
            assign(linkId, slotIdx);
        }
    }

    for (const g of getGraphs(graph)) {
        for (const link of getGraphLinks(g)) {
            if (!link || link.id == null || assignedLinks.has(link.id)) continue;
            if (String(link.origin_id) !== String(node.id)) continue;
            const slotIdx = Number(link.origin_slot);
            assign(link.id, Number.isInteger(slotIdx) && slotIdx >= 0 ? slotIdx : 0);
        }
    }

    node.properties._linkItemMap = nextMap;
    return { passLinks: [...passLinks], byItem };
}

function applyLinksAndOriginSlots(node, graph) {
    for (let outIdx = 0; outIdx < node.outputs.length; outIdx++) {
        const slot = node.outputs[outIdx];
        const validIds = [];
        for (const linkId of getSlotLinkIds(slot)) {
            const link = findLink(graph, linkId);
            if (!link) continue;
            if (String(link.origin_id) === String(node.id)) {
                link.origin_slot = outIdx;
                if (isSafeToMutateLinks()) link.type = slot.type;
            }
            validIds.push(linkId);
        }
        slot.links = validIds;
    }

    // Also ensure every link in graph.links originating from `node` points to its matching slot
    for (const g of getGraphs(graph)) {
        for (const link of getGraphLinks(g)) {
            if (!link || String(link.origin_id) !== String(node.id)) continue;
            const itemIdx = node.properties?._linkItemMap?.[String(link.id)];
            if (typeof itemIdx !== "number") continue;
            const targetOutIdx = node.outputs.findIndex((s) => s._bundleItemIndex === itemIdx);
            if (targetOutIdx !== -1) {
                link.origin_slot = targetOutIdx;
                if (!node.outputs[targetOutIdx].links.includes(link.id)) {
                    node.outputs[targetOutIdx].links.push(link.id);
                }
            }
        }
    }
}

function renderUnbundlerOutputs(node, allowShrink = false) {
    if (!node || node.comfyClass !== NODE_UNBUNDLER) return;

    node.properties = node.properties || {};
    if (typeof node.properties.hideUnusedOutputs !== "boolean") {
        node.properties.hideUnusedOutputs = false;
    }

    const bundleLabel =
        typeof node.properties.bundleLabel === "string" && node.properties.bundleLabel.trim()
            ? node.properties.bundleLabel.trim()
            : "BUNDLE";

    applyBundleInputLabel(node, bundleLabel);

    const hideUnused = Boolean(node.properties.hideUnusedOutputs);
    const items = Array.isArray(node.properties.wireItems)
        ? node.properties.wireItems.slice(0, MAX_SLOTS)
        : [];
    const customLabels = sanitizeCustomLabels(node.properties.customOutputLabels, items);
    node.properties.customOutputLabels = customLabels;

    const graph = node.graph || app.canvas?.graph || app.graph;
    const prevOutputs = Array.isArray(node.outputs) ? node.outputs : [];
    const { passLinks, byItem } = collectLinksByBundleItem(node, graph, prevOutputs);

    const activeIndices = [];
    for (let i = 0; i < items.length; i++) {
        const hasLinks = (byItem.get(i)?.size || 0) > 0;
        if (!hideUnused || hasLinks) {
            activeIndices.push(i);
        }
    }

    syncActiveIndicesWidget(node, hideUnused ? activeIndices : null);

    const nextOutputs = [makePassThroughSlot(bundleLabel, passLinks)];
    for (const itemIdx of activeIndices) {
        const info = items[itemIdx] || { type: "*", name: null };
        const isItemBundle = isBundleType(info.type);
        const type = isItemBundle ? "BUNDLE" : (info.type || "*");
        const autoLabel = formatLabel(info.name, `output_${itemIdx + 1}`, true);

        let label = customLabels[itemIdx] || autoLabel;
        if (!isItemBundle && label.trim().toUpperCase() === "BUNDLE") {
            label = `OUTPUT_${itemIdx + 1}`;
        }

        const slotObj = {
            name: label,
            label,
            type,
            links: [...(byItem.get(itemIdx) || [])],
            _bundleItemIndex: itemIdx,
        };
        if (isItemBundle) applyBundleStyle(slotObj);
        nextOutputs.push(slotObj);
    }

    node.outputs = nextOutputs;
    applyLinksAndOriginSlots(node, graph);

    // Re-apply on next animation frame in case ComfyUI/LiteGraph mutates slot.links or origin_slot right after
    requestAnimationFrame(() => {
        if (!Array.isArray(node.outputs)) return;
        applyLinksAndOriginSlots(node, node.graph || app.canvas?.graph || app.graph);
    });

    fitNodeSize(node, allowShrink);
}

function resetPastedUnbundler(node) {
    if (!node || node.comfyClass !== NODE_UNBUNDLER) return false;
    node._bundleJustPasted = false;

    if (node.inputs?.[0]?.link != null) {
        syncUnbundler(node, true);
        return true;
    }

    node.properties = node.properties || {};
    node.properties.wireItems = [];
    node.properties.customOutputLabels = {};
    node.properties.bundleLabel = "BUNDLE";
    node.properties.hideUnusedOutputs = false;
    node.properties._linkItemMap = {};
    node.outputs = [makePassThroughSlot("BUNDLE")];
    applyBundleInputLabel(node, "bundle");
    syncActiveIndicesWidget(node, null);
    fitNodeSize(node, true);
    return true;
}

function syncUnbundler(node, allowShrink = false) {
    if (!node || node.comfyClass !== NODE_UNBUNDLER) return;
    if (node._bundleJustPasted) {
        resetPastedUnbundler(node);
        return;
    }

    node.properties = node.properties || {};
    const resolved = resolveUpstreamBundle(node);

    if (resolved?.bundleLabel) {
        node.properties.bundleLabel = resolved.bundleLabel;
    } else if (node.inputs?.[0]?.link == null) {
        node.properties.bundleLabel = "BUNDLE";
    }

    if (resolved?.items && resolved.items.length > 0) {
        const nextItems = resolved.items.slice(0, MAX_SLOTS).map(({ type, name }) => ({ type, name }));
        node.properties.wireItems = nextItems;
        node.properties.customOutputLabels = sanitizeCustomLabels(
            node.properties.customOutputLabels,
            nextItems
        );
    } else if (
        (!Array.isArray(node.properties.wireItems) || node.properties.wireItems.length === 0) &&
        !isConfiguring &&
        (!Array.isArray(node.outputs) || node.outputs.length === 0)
    ) {
        node.properties.wireItems = [{ type: "*", name: null }];
    }

    renderUnbundlerOutputs(node, allowShrink);
}

/* ---------------- SYNC & HOOKS ---------------- */

function syncAll(preferredGraph = null) {
    const bundlers = [];
    const unbundlers = [];
    const graphs = new Set();
    const seen = new Set();

    for (const g of getGraphs(preferredGraph)) {
        walkAllNodes(g, (node, ng) => {
            if (seen.has(node)) return;
            seen.add(node);
            if (ng) graphs.add(ng);
            if (node.comfyClass === NODE_BUNDLER) bundlers.push(node);
            else if (node.comfyClass === NODE_UNBUNDLER) {
                attachUnbundlerHooks(node);
                unbundlers.push(node);
            }
        });
    }

    for (const b of bundlers) syncBundler(b);

    const snapshot = () =>
        unbundlers.map((u) =>
            JSON.stringify((u.outputs || []).map((o) => [o.name, o.label, o.type, o._bundleItemIndex]))
        );

    for (let pass = 0; pass <= unbundlers.length; pass++) {
        const before = snapshot();
        for (const u of unbundlers) syncUnbundler(u);
        if (before.every((v, i) => v === snapshot()[i])) break;
    }

    registerBundleColor();
    for (const g of graphs) {
        colorBundleLinks(g);
        g.setDirtyCanvas?.(true, true);
    }
}

function scheduleSync(preferredGraph = null) {
    if (syncScheduled) return;
    syncScheduled = true;
    requestAnimationFrame(() => {
        syncScheduled = false;
        syncAll(preferredGraph);
    });
}

function attachUnbundlerHooks(node) {
    if (node._bundleHooksAttached) return;
    node._bundleHooksAttached = true;

    const origConn = node.onConnectionsChange;
    node.onConnectionsChange = function (...args) {
        const res = origConn?.apply(this, args);
        fitNodeSize(this, false);
        if (!isConfiguring) scheduleSync(this.graph);
        return res;
    };

    const origPaste = node.onPaste;
    node.onPaste = function (...args) {
        markPaste();
        this._bundleJustPasted = true;
        const res = origPaste?.apply(this, args);
        resetPastedUnbundler(this);
        return res;
    };

    const origConfigure = node.onConfigure;
    node.onConfigure = function (...args) {
        const res = origConfigure?.apply(this, args);
        if (this._bundleJustPasted || (isPasting() && this.inputs?.[0]?.link == null)) {
            resetPastedUnbundler(this);
        }
        return res;
    };

    const origMenu = node.getExtraMenuOptions;
    node.getExtraMenuOptions = function (_canvas, options) {
        origMenu?.apply(this, arguments);
        const hide = Boolean(this.properties?.hideUnusedOutputs);
        options.push(null, {
            content: `${hide ? "✓ " : "  "}Unbundle: Hide Unused Outputs`,
            callback: () => {
                this.properties.hideUnusedOutputs = !hide;
                renderUnbundlerOutputs(this, true);
                scheduleSync(this.graph);
            },
        });
    };
}

function installCanvasHooks() {
    if (!window._bundleKeyPasteHook) {
        window._bundleKeyPasteHook = true;
        window.addEventListener("paste", markPaste, true);
        window.addEventListener("keydown", (e) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v") markPaste();
        }, true);
    }

    const proto = typeof LGraphCanvas !== "undefined" ? LGraphCanvas.prototype : null;
    for (const target of [app.canvas, proto].filter(Boolean)) {
        if (!target._bundlePasteWrapped && typeof target.pasteFromClipboard === "function") {
            target._bundlePasteWrapped = true;
            const orig = target.pasteFromClipboard;
            target.pasteFromClipboard = function (...args) {
                markPaste();
                const graph = this.graph || app.graph;
                const beforeIds = new Set((graph?._nodes || graph?.nodes || []).map((n) => n?.id));
                const res = orig.apply(this, args);
                const newlyAdded = (graph?._nodes || graph?.nodes || []).filter(
                    (n) => n?.comfyClass === NODE_UNBUNDLER && !beforeIds.has(n.id)
                );
                for (const n of newlyAdded) {
                    n._bundleJustPasted = true;
                    resetPastedUnbundler(n);
                }
                requestAnimationFrame(() => {
                    for (const n of graph?._nodes || graph?.nodes || []) {
                        if (n?.comfyClass === NODE_UNBUNDLER && n._bundleJustPasted) {
                            resetPastedUnbundler(n);
                        }
                    }
                });
                return res;
            };
        }

        if (!target._bundleDrawWrapped && typeof target.drawNode === "function") {
            target._bundleDrawWrapped = true;
            const origDraw = target.drawNode;
            target.drawNode = function (node, ctx) {
                if (
                    node?.comfyClass === NODE_UNBUNDLER &&
                    !node.graph &&
                    Array.isArray(node.outputs) &&
                    node.outputs.length > 1
                ) {
                    const origOuts = node.outputs;
                    node.outputs = origOuts.slice(0, 1);
                    try {
                        return origDraw.call(this, node, ctx);
                    } finally {
                        node.outputs = origOuts;
                    }
                }
                return origDraw.call(this, node, ctx);
            };
        }
    }

    if (app.canvas && !app.canvas._bundleNavWrapped) {
        app.canvas._bundleNavWrapped = true;
        for (const fnName of ["setGraph", "openSubgraph"]) {
            const orig = app.canvas[fnName];
            if (typeof orig === "function") {
                app.canvas[fnName] = function (...args) {
                    const res = orig.apply(this, args);
                    scheduleSync(this.graph);
                    return res;
                };
            }
        }
    }
}

function applyInitialSize(node, width = MIN_NODE_WIDTH, height = MIN_NODE_HEIGHT) {
    if (!node || typeof node.setSize !== "function") return;
    const apply = () => {
        const curW = typeof node.size?.[0] === "number" ? node.size[0] : 0;
        const curH = typeof node.size?.[1] === "number" ? node.size[1] : 0;
        if (width !== curW || height !== curH) {
            node.setSize([width, height]);
        }
        node.setDirtyCanvas?.(true, true);
    };
    apply();
    requestAnimationFrame(apply);
}

app.registerExtension({
    name: "comfyui.bundle.wires",

    async beforeRegisterNodeDef(nodeType, nodeData) {
        const cls = nodeData?.name;
        if (cls === NODE_BUNDLER) {
            nodeType.description = DESCRIPTIONS[cls];
            if (nodeData) {
                nodeData.description = DESCRIPTIONS[cls];
                if (nodeData.input?.optional) {
                    nodeData.input.optional = {
                        input_1: nodeData.input.optional.input_1 || ["*", {}],
                    };
                }
                if (Array.isArray(nodeData.input_order?.optional)) {
                    nodeData.input_order.optional = ["input_1"];
                }
            }
        } else if (cls === NODE_UNBUNDLER) {
            nodeType.description = DESCRIPTIONS[cls];
            if (nodeData) {
                nodeData.description = DESCRIPTIONS[cls];
                if (Array.isArray(nodeData.output)) nodeData.output = ["*"];
                if (Array.isArray(nodeData.output_name)) nodeData.output_name = ["OUTPUT_1"];
                if (Array.isArray(nodeData.output_is_list)) nodeData.output_is_list = [false];
            }
        }
    },

    async nodeCreated(node) {
        installCanvasHooks();

        if (node.comfyClass === NODE_BUNDLER) {
            node.description = DESCRIPTIONS[NODE_BUNDLER];
            node.properties = node.properties || {};
            syncBundlerOutput(node);
            node.inputs = node.inputs || [];
            while (node.inputs.length > 1) node.removeInput(node.inputs.length - 1);
            if (node.inputs.length === 0) node.addInput("input_1", "*");
            node.inputs[0].name = "input_1";
            node.inputs[0].label = "input_1";
            applyWildcardStyle(node.inputs[0]);

            const origConn = node.onConnectionsChange;
            node.onConnectionsChange = function (...args) {
                const res = origConn?.apply(this, args);
                fitNodeSize(this, false);
                if (!isConfiguring) scheduleSync(this.graph);
                return res;
            };
            applyInitialSize(node, MIN_NODE_WIDTH, MIN_NODE_HEIGHT);
        }

        if (node.comfyClass === NODE_UNBUNDLER) {
            node.description = DESCRIPTIONS[NODE_UNBUNDLER];
            node.properties = node.properties || {};
            if (typeof node.properties.hideUnusedOutputs !== "boolean") {
                node.properties.hideUnusedOutputs = false;
            }
            if (!node.properties.bundleLabel) {
                node.properties.bundleLabel = "BUNDLE";
            }
            if (isPasting() && node.inputs?.[0]?.link == null) {
                node._bundleJustPasted = true;
            }
            node.outputs = [makePassThroughSlot(node.properties.bundleLabel)];
            applyBundleInputLabel(node, node.properties.bundleLabel);
            attachUnbundlerHooks(node);
            syncActiveIndicesWidget(node, null);
            applyInitialSize(node, MIN_NODE_WIDTH, MIN_NODE_HEIGHT);
        }
    },

    async afterConfigureGraph() {
        isConfiguring = true;
        settleUntil = performance.now() + 300;
        clearTimeout(configSettleTimer);
        installCanvasHooks();

        try {
            syncAll(app.canvas?.graph || app.graph);
        } finally {
            configSettleTimer = setTimeout(() => {
                isConfiguring = false;
                syncAll(app.canvas?.graph || app.graph);
            }, 150);
        }
    },
});