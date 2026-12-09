# ComfyUI SimpleBundler

Combine multiple wires of any type into a single `BUNDLE` wire and unpack them anywhere in your workflow to speed up graph building and minimize visual clutter.

## Nodes

| NODE | PURPOSE |
| :--- | :--- |
| **Bundle Wires** | Combines up to 64 inputs into a single `BUNDLE` output. |
| **Unbundle Wires** | Splits a `BUNDLE` back into its original outputs. |

## Features

- **Combine Wires:** Bundle models, CLIPs, VAEs, latents, or any other type into a single `BUNDLE` using the **Bundle Wires** node.
- **Unpack Bundle:** Split a `BUNDLE` into its original outputs using the **Unbundle Wires** node.
- **Nested Bundles:** Bundle existing `BUNDLE` wires inside new ones to any depth, unpacking each nested layer with its own **Unbundle Wires** node.
- **Automatic Label Propagation:** Preserves original wire label for inputs (lowercase) and outputs (UPPERCASE).
- **Pass-Through BUNDLE:** The first output of **Unbundle Wires** is the `BUNDLE` itself, so the node also acts as a rerout.
- **Hide Unused Outputs:** Via context menu, unused outputs can be hidden from the **Unbundle Wires** node.

## Examples

**Bundle Inputs into a single wire**

<img src="images/Bundler.jpg" alt="Bundle Inputs into a single wire" width="800"/>
<br>
<br>

**Split bundle into individual outputs inside Subgraph**

<img src="images/Subgraph-Unbundler.jpg" alt="Split bundle into individual outputs inside Subgraph" width="800"/>
<br>
<br>

**Nested bundles**

<img src="images/Nested%20Bundles.jpg" alt="Nested bundles" width="800"/>
<br>
<br>

**Hide Unused Outputs via context menu**

<img src="images/context%20menu.jpg" alt="Hide Unused Outputs via context menu" width="200"/>

## Installation

### ComfyUI Nodes Manager
1. Open the Nodes Manager by clicking the **Extensions** button at the top in ComfyUI, search for **SimpleBundler**, and click **Install**.
2. Restart ComfyUI and refresh your browser.

### Manual
```bash
cd ComfyUI/custom_nodes
git clone https://github.com/andi-94/ComfyUI-SimpleBundler.git
```

## AI Disclosure

This extension has been created with the assistance of AI.