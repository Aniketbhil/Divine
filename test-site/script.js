const CITIES_BY_STATE = {
  Maharashtra: ["Mumbai", "Pune", "Nagpur"],
  Karnataka: ["Bengaluru", "Mysuru", "Mangaluru"],
  "Tamil Nadu": ["Chennai", "Coimbatore", "Madurai"],
};

const DISPLAY_FIELDS = [
  { name: "full_name", label: "Full name" },
  { name: "email", label: "Email" },
  { name: "phone", label: "Phone" },
  { name: "date_of_birth", label: "Date of birth" },
  { name: "gender", label: "Gender" },
  { name: "address", label: "Address" },
  { name: "state", label: "State" },
  { name: "city", label: "City" },
  { name: "postal_code", label: "Postal code" },
  { name: "course", label: "Course" },
];

const form = document.getElementById("admission-form");
const stateSelect = document.getElementById("state");
const citySelect = document.getElementById("city");
const resultSection = document.getElementById("submission-result");
const resultList = document.getElementById("result-list");

function resetCitySelect(placeholder) {
  citySelect.replaceChildren();
  const option = document.createElement("option");
  option.value = "";
  option.textContent = placeholder;
  citySelect.appendChild(option);
  citySelect.disabled = true;
}

function updateCityOptions() {
  const cities = CITIES_BY_STATE[stateSelect.value];
  if (!cities) {
    resetCitySelect("Select a state first");
    return;
  }

  citySelect.replaceChildren();
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = "Select a city";
  citySelect.appendChild(placeholder);

  for (const city of cities) {
    const option = document.createElement("option");
    option.value = city;
    option.textContent = city;
    citySelect.appendChild(option);
  }

  citySelect.disabled = false;
}

stateSelect.addEventListener("change", updateCityOptions);

form.addEventListener("submit", (event) => {
  event.preventDefault();

  const data = new FormData(form);
  resultList.replaceChildren();

  for (const field of DISPLAY_FIELDS) {
    const dt = document.createElement("dt");
    dt.textContent = field.label;
    const dd = document.createElement("dd");
    dd.textContent = data.get(field.name) || "";
    resultList.append(dt, dd);
  }

  const hostelDt = document.createElement("dt");
  hostelDt.textContent = "Hostel required";
  const hostelDd = document.createElement("dd");
  hostelDd.textContent = data.has("hostel_required") ? "Yes" : "No";
  resultList.append(hostelDt, hostelDd);

  resultSection.hidden = false;
  resultSection.scrollIntoView({ behavior: "smooth", block: "nearest" });
});

form.addEventListener("reset", () => {
  resetCitySelect("Select a state first");
  resultList.replaceChildren();
  resultSection.hidden = true;
});
