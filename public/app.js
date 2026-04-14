const state = {
  config: null,
  contacts: []
};

const elements = {
  apiStatusText: document.getElementById("apiStatusText"),
  apiStatusCard: document.getElementById("apiStatusCard"),
  searchForm: document.getElementById("searchForm"),
  searchInput: document.getElementById("searchInput"),
  searchButton: document.getElementById("searchButton"),
  results: document.getElementById("results"),
  feedback: document.getElementById("feedback"),
  template: document.getElementById("contactTemplate"),
  countryCode: document.getElementById("countryCode"),
  traitName: document.getElementById("traitName"),
  activeValue: document.getElementById("activeValue"),
  inactiveValue: document.getElementById("inactiveValue"),
  saveSettingsButton: document.getElementById("saveSettingsButton")
};

init();

async function init() {
  wireEvents();
  await loadConfig();
}

function wireEvents() {
  elements.searchForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    await searchContacts();
  });

  elements.saveSettingsButton.addEventListener("click", () => {
    saveSettings();
    showFeedback("Settings saved in this browser.", false);
  });
}

async function loadConfig() {
  try {
    const response = await fetch("/api/config");
    const data = await response.json();
    state.config = {
      ...data.defaults,
      ...readSavedSettings()
    };

    applySettingsToForm(state.config);
    updateStatusCard(data.hasApiKey);
  } catch (error) {
    updateStatusCard(false, error.message);
  }
}

function readSavedSettings() {
  try {
    return JSON.parse(localStorage.getItem("interakt-dashboard-settings") || "{}");
  } catch {
    return {};
  }
}

function saveSettings() {
  state.config = getSettingsFromForm();
  localStorage.setItem("interakt-dashboard-settings", JSON.stringify(state.config));
}

function applySettingsToForm(config) {
  elements.countryCode.value = config.countryCode || "+91";
  elements.traitName.value = config.traitName || "chatbot_status";
  elements.activeValue.value = stringifySetting(config.activeValue);
  elements.inactiveValue.value = stringifySetting(config.inactiveValue);
}

function getSettingsFromForm() {
  return {
    countryCode: elements.countryCode.value.trim() || "+91",
    traitName: elements.traitName.value.trim() || "chatbot_status",
    activeValue: elements.activeValue.value,
    inactiveValue: elements.inactiveValue.value
  };
}

function stringifySetting(value) {
  return value == null ? "" : String(value);
}

function updateStatusCard(hasApiKey, errorMessage = "") {
  const dot = elements.apiStatusCard.querySelector(".status-dot");
  if (hasApiKey) {
    dot.style.background = "#157347";
    dot.style.boxShadow = "0 0 0 6px rgba(21, 115, 71, 0.15)";
    elements.apiStatusText.textContent = "API key detected. Ready to search and update contacts.";
    return;
  }

  dot.style.background = "#8e2c2c";
  dot.style.boxShadow = "0 0 0 6px rgba(142, 44, 44, 0.15)";
  elements.apiStatusText.textContent = errorMessage || "Missing Interakt API key in the local server env file.";
}

async function searchContacts() {
  saveSettings();

  const query = elements.searchInput.value.trim();
  if (!query) {
    showFeedback("Enter a name, phone number, or trait value to search.", true);
    return;
  }

  setLoading(true, "Searching Interakt contacts…");

  try {
    const response = await fetch(`/api/contacts?query=${encodeURIComponent(query)}&limit=20`);
    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.detail || data.error || "Search failed.");
    }

    state.contacts = data.contacts || [];
    renderContacts();
    showFeedback(
      state.contacts.length
        ? `Found ${state.contacts.length} matching contact${state.contacts.length === 1 ? "" : "s"}.`
        : "No matching contacts found."
    );
  } catch (error) {
    showFeedback(error.message, true);
  } finally {
    setLoading(false);
  }
}

function renderContacts() {
  elements.results.innerHTML = "";

  if (!state.contacts.length) {
    return;
  }

  const config = getSettingsFromForm();

  for (const contact of state.contacts) {
    const fragment = elements.template.content.cloneNode(true);
    const card = fragment.querySelector(".contact-card");
    const name = fragment.querySelector(".contact-name");
    const meta = fragment.querySelector(".contact-meta");
    const statusPill = fragment.querySelector(".status-pill");
    const toggle = fragment.querySelector(".toggle-button");
    const traitGrid = fragment.querySelector(".trait-grid");

    const currentValue = contact.traits?.[config.traitName];
    const isActive = String(currentValue ?? "") === String(config.activeValue);

    name.textContent = contact.name || "Unnamed contact";
    meta.textContent = [
      `${contact.countryCode} ${contact.phoneNumber}`.trim(),
      contact.name ? "" : "No saved name"
    ]
      .filter(Boolean)
      .join(" • ");

    paintStatus(statusPill, isActive);
    paintToggle(toggle, isActive);
    toggle.addEventListener("click", async () => {
      await toggleChatbot(toggle, contact, !isActive);
    });

    const displayTraits = buildTraitDisplay(contact, config.traitName);
    for (const [label, value] of displayTraits) {
      const wrapper = document.createElement("div");
      const dt = document.createElement("dt");
      const dd = document.createElement("dd");
      dt.textContent = label;
      dd.textContent = value;
      wrapper.append(dt, dd);
      traitGrid.appendChild(wrapper);
    }

    elements.results.appendChild(card);
  }
}

function buildTraitDisplay(contact, selectedTraitName) {
  const pairs = [
    ["chatbot status", stringifySetting(contact.traits?.[selectedTraitName] ?? "(empty)")],
    ["customer name", contact.name || "(empty)"],
    ["phone number", `${contact.countryCode} ${contact.phoneNumber}`.trim() || "(empty)"]
  ];

  for (const [key, value] of Object.entries(contact.traits || {}).slice(0, 6)) {
    if (key === selectedTraitName || key === "name") {
      continue;
    }
    pairs.push([key, stringifySetting(value)]);
  }

  return pairs;
}

async function toggleChatbot(button, contact, chatbotActive) {
  const previousText = button.textContent;
  const settings = getSettingsFromForm();

  button.disabled = true;
  button.textContent = chatbotActive ? "Activating…" : "Pausing…";

  try {
    const response = await fetch("/api/toggle", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        phoneNumber: contact.phoneNumber,
        countryCode: contact.countryCode || settings.countryCode,
        userId: contact.userId,
        traitName: settings.traitName,
        activeValue: settings.activeValue,
        inactiveValue: settings.inactiveValue,
        chatbotActive
      })
    });

    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.detail || data.error || "Update failed.");
    }

    contact.traits = {
      ...(contact.traits || {}),
      [settings.traitName]: chatbotActive ? settings.activeValue : settings.inactiveValue
    };

    paintToggle(button, chatbotActive);
    showFeedback(
      `${contact.name || contact.phoneNumber}: chatbot turned ${chatbotActive ? "on" : "off"}.`
    );
    renderContacts();
  } catch (error) {
    button.textContent = previousText;
    showFeedback(error.message, true);
  } finally {
    button.disabled = false;
  }
}

function paintToggle(button, isActive) {
  button.classList.toggle("is-active", isActive);
  button.classList.toggle("is-inactive", !isActive);
  button.setAttribute("aria-pressed", String(isActive));
  button.textContent = isActive ? "Turn Chatbot Off" : "Turn Chatbot On";
}

function paintStatus(statusPill, isActive) {
  statusPill.classList.toggle("on", isActive);
  statusPill.classList.toggle("off", !isActive);
  statusPill.textContent = isActive ? "Chatbot is currently ON" : "Chatbot is currently OFF";
}

function setLoading(isLoading, message = "") {
  elements.searchButton.disabled = isLoading;
  if (message) {
    showFeedback(message, false);
  }
}

function showFeedback(message, isError = false) {
  elements.feedback.hidden = false;
  elements.feedback.textContent = message;
  elements.feedback.classList.toggle("error", isError);
}
