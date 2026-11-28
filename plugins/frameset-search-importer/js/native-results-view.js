"use strict";

function createResultsView({ grid, emptyState, resultCount, emptyTitle, emptyMessage, onSave }) {
  const cards = new Map();
  const setEmpty = (visible, title, message) => {
    emptyState.hidden = !visible;
    if (title) emptyTitle.textContent = title;
    if (message) emptyMessage.textContent = message;
  };
  const clear = () => {
    grid.replaceChildren();
    cards.clear();
    resultCount.textContent = "0 frames";
  };
  const append = (results) => {
    for (const frame of results) {
      if (cards.has(frame.frameId)) continue;
      const card = document.createElement("article");
      card.className = "result-card";
      card.dataset.frameId = frame.frameId;
      const image = document.createElement("img");
      image.src = frame.frameUrl;
      image.alt = frame.title || "Frame Set still";
      image.loading = "lazy";
      image.addEventListener("error", () => {
        image.replaceWith(Object.assign(document.createElement("div"), {
          className: "result-card-image-error",
          textContent: "Image unavailable",
        }));
      }, { once: true });
      const action = document.createElement("button");
      action.type = "button";
      action.className = "result-card-action";
      action.textContent = "↓";
      action.setAttribute("aria-label", "Save to Eagle");
      action.title = "Save to Eagle";
      action.addEventListener("click", () => onSave(frame, action));
      card.append(image, action);
      grid.append(card);
      cards.set(frame.frameId, action);
    }
    resultCount.textContent = `${cards.size} frame${cards.size === 1 ? "" : "s"}`;
    setEmpty(cards.size === 0);
  };
  const updateStatus = (status) => {
    const action = cards.get(status?.key || status?.frameId);
    if (!action) return;
    action.className = "result-card-action";
    if (status.state === "queued" || status.state === "importing") {
      action.classList.add("saving");
      action.textContent = "…";
      action.setAttribute("aria-label", "Saving to Eagle");
      action.title = "Saving to Eagle";
      action.disabled = true;
    } else if (status.state === "done") {
      action.classList.add("saved");
      action.textContent = "✓";
      action.setAttribute("aria-label", "Saved to Eagle");
      action.title = "Saved to Eagle";
      action.disabled = true;
    } else if (status.state === "error") {
      action.classList.add("retry");
      action.textContent = "↻";
      action.setAttribute("aria-label", "Retry save to Eagle");
      action.title = status.error || "Retry save to Eagle";
      action.disabled = false;
    } else {
      action.textContent = "↓";
      action.setAttribute("aria-label", "Save to Eagle");
      action.title = "Save to Eagle";
      action.disabled = false;
    }
  };
  return { append, clear, updateStatus, setEmpty };
}

module.exports = { createResultsView };
