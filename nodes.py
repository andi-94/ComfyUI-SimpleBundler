import json

MAX_SLOTS = 64


class AnyType(str):
    """Wildcard socket type compatible with any ComfyUI type."""

    def __ne__(self, value: object) -> bool:
        return False


ANY = AnyType("*")


def _normalize_label(raw_name, fallback, uppercase=False):
    text = str(raw_name).strip() if raw_name is not None else ""
    cleaned = "_".join((text or fallback).split())
    return cleaned.upper() if uppercase else cleaned.lower()


def _parse_json_dict(raw):
    if isinstance(raw, dict):
        return raw
    if isinstance(raw, str) and raw.strip():
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, dict):
                return parsed
        except Exception:
            pass
    return {}


def _parse_active_indices(raw_indices, max_len):
    if not isinstance(raw_indices, str) or not raw_indices.strip():
        return None
    try:
        parsed = json.loads(raw_indices)
    except Exception:
        return None
    if not isinstance(parsed, list):
        return None
    return [
        idx
        for idx in parsed
        if isinstance(idx, int) and not isinstance(idx, bool) and 0 <= idx < max_len
    ]


def _extract_bundle_items(bundle, meta_map=None):
    meta = meta_map if isinstance(meta_map, dict) else {}

    if isinstance(bundle, dict) and bundle.get("type") == "BUNDLE_DATA" and isinstance(bundle.get("items"), list):
        items = []
        for idx, entry in enumerate(bundle["items"]):
            fallback_meta = meta.get(f"input_{idx + 1}") or f"wire_{idx + 1}"
            if isinstance(entry, dict) and "value" in entry:
                name = _normalize_label(entry.get("name") or fallback_meta, f"WIRE_{idx + 1}", uppercase=True)
                val = entry["value"]
            else:
                name = _normalize_label(fallback_meta, f"WIRE_{idx + 1}", uppercase=True)
                val = entry
            items.append({"name": name, "value": val})
        return items

    if isinstance(bundle, dict) and isinstance(bundle.get("slots"), list):
        raw_list = bundle["slots"]
    elif isinstance(bundle, (list, tuple)):
        raw_list = bundle
    else:
        return []

    return [
        {
            "name": _normalize_label(
                meta.get(f"input_{i + 1}") or f"wire_{i + 1}",
                f"WIRE_{i + 1}",
                uppercase=True,
            ),
            "value": val,
        }
        for i, val in enumerate(raw_list)
    ]


class BundleWires:
    DESCRIPTION = (
        "Collects multiple inputs of any type into a single white BUNDLE wire. "
        "Dynamically expands as inputs are connected, up to 64 inputs."
    )

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {},
            "optional": {f"input_{i}": (ANY,) for i in range(1, MAX_SLOTS + 1)},
            "hidden": {"wire_meta": "STRING"},
        }

    @classmethod
    def VALIDATE_INPUTS(cls, **kwargs):
        return True

    RETURN_TYPES = ("BUNDLE",)
    RETURN_NAMES = ("BUNDLE",)
    FUNCTION = "bundle"
    CATEGORY = "utils/bundle"

    def bundle(self, wire_meta=None, **kwargs):
        meta_map = _parse_json_dict(wire_meta)
        items = []
        for i in range(1, MAX_SLOTS + 1):
            key = f"input_{i}"
            if key in kwargs:
                val = kwargs[key]
                raw_name = meta_map.get(key) or key
                is_bundle = isinstance(val, dict) and val.get("type") == "BUNDLE_DATA"
                items.append({
                    "name": _normalize_label(raw_name, f"wire_{i}", uppercase=False),
                    "is_bundle": is_bundle,
                    "value": val,
                })

        return ({
            "type": "BUNDLE_DATA",
            "version": 3,
            "items": items,
        },)


class UnbundleWires:
    DESCRIPTION = (
        "Unpacks a BUNDLE wire back into individual outputs alongside a BUNDLE pass-through output."
    )

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {"bundle": ("BUNDLE",)},
            "optional": {"active_item_indices": ("STRING", {"default": ""})},
        }

    RETURN_TYPES = tuple(ANY for _ in range(MAX_SLOTS + 1))
    RETURN_NAMES = tuple(f"OUTPUT_{i}" for i in range(1, MAX_SLOTS + 2))
    FUNCTION = "unbundle"
    CATEGORY = "utils/bundle"

    def unbundle(self, bundle, active_item_indices=""):
        items = _extract_bundle_items(bundle)
        pass_through = (
            bundle
            if isinstance(bundle, dict)
            else {"type": "BUNDLE_DATA", "version": 3, "items": []}
        )

        selected = _parse_active_indices(active_item_indices, len(items))
        indices = selected if selected is not None else list(range(len(items)))

        outputs = [pass_through]
        for idx in indices[:MAX_SLOTS]:
            outputs.append(items[idx]["value"])

        outputs.extend([None] * (MAX_SLOTS + 1 - len(outputs)))
        return tuple(outputs[: MAX_SLOTS + 1])


NODE_CLASS_MAPPINGS = {
    "BundleWires": BundleWires,
    "UnbundleWires": UnbundleWires,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "BundleWires": "Bundle Wires",
    "UnbundleWires": "Unbundle Wires",
}