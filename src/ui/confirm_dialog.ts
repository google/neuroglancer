/**
 * @license
 * Copyright 2026 Google Inc.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import "#src/ui/confirm_dialog.css";
import svg_layers from "ikonate/icons/layers.svg?raw";
import type { ManagedUserLayer } from "#src/layer/index.js";
import { deleteLayer } from "#src/layer/index.js";
import { FramedDialog } from "#src/overlay.js";
import type { Borrowed } from "#src/util/disposable.js";
import { makeIcon } from "#src/widget/icon.js";

export interface ConfirmDialogOptions {
  title: string;
  /** Plain text, or a node for messages that need markup (e.g. inline icons). */
  message: string | Node;
  confirmText?: string;
  cancelText?: string;
  onConfirm: () => void;
}

/**
 * Modal dialog asking the user to confirm an action.  The confirm button has
 * initial focus, so Enter/Space confirms; Escape, the close icon, or the cancel
 * button dismiss the dialog without running `onConfirm`.
 */
export class ConfirmDialog extends FramedDialog {
  confirmButton: HTMLButtonElement;

  constructor(options: ConfirmDialogOptions) {
    const {
      title,
      message,
      confirmText = "OK",
      cancelText = "Cancel",
      onConfirm,
    } = options;
    super(title, cancelText, "neuroglancer-confirm-dialog");

    const messageElement = document.createElement("div");
    messageElement.classList.add("neuroglancer-confirm-dialog-message");
    if (typeof message === "string") {
      const p = document.createElement("p");
      p.textContent = message;
      messageElement.appendChild(p);
    } else {
      messageElement.appendChild(message);
    }
    this.body.appendChild(messageElement);

    const confirmButton = (this.confirmButton =
      document.createElement("button"));
    confirmButton.classList.add("neuroglancer-confirm-dialog-confirm-button");
    confirmButton.textContent = confirmText;
    confirmButton.addEventListener("click", () => {
      if (this.wasDisposed) return;
      this.close();
      onConfirm();
    });
    this.footer.appendChild(confirmButton);
    confirmButton.focus();
  }
}

/**
 * Asks the user to confirm before permanently deleting `managedLayer`.
 */
export function confirmDeleteLayer(managedLayer: Borrowed<ManagedUserLayer>) {
  if (managedLayer.wasDisposed) return;
  new ConfirmDialog({
    title: "Delete layer",
    message: `Delete layer "${managedLayer.name}"? This cannot be undone.`,
    confirmText: "Delete",
    onConfirm: () => deleteLayer(managedLayer),
  });
}

/**
 * Asks the user to confirm before archiving `managedLayer`, which disables it
 * and removes it from every layer group.  Used when the layer's close button
 * would otherwise leave it in no layer group at all.
 */
export function confirmArchiveLayer(managedLayer: Borrowed<ManagedUserLayer>) {
  if (managedLayer.wasDisposed || managedLayer.archived) return;
  const message = document.createDocumentFragment();

  const first = document.createElement("p");
  first.append(
    `Layer "${managedLayer.name}" is not shown in any other layer group. ` +
      "Removing it here will archive it: the layer is disabled and removed " +
      "from all views.",
  );
  message.appendChild(first);

  const second = document.createElement("p");
  const icon = makeIcon({ svg: svg_layers, clickable: false });
  icon.classList.add("neuroglancer-confirm-dialog-inline-icon");
  second.append(
    "Archived layers are not deleted. To restore it, open the layer list with the ",
    icon,
    " button at the top of the screen and tick the checkbox next to the layer.",
  );
  message.appendChild(second);

  new ConfirmDialog({
    title: "Archive layer",
    message,
    confirmText: "Archive layer",
    onConfirm: () => {
      if (managedLayer.wasDisposed) return;
      managedLayer.setArchived(true);
    },
  });
}
