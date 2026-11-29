// The host's own drop zone and file input on the `?media=1` page, as a site might have them beside its editable
// fields. The editor's page-wide drop guard leaves both alone: the zone handles its drop first (preventDefault), and a
// file input keeps its native drop. Each writes what it got into #host-result, for the specs.
const zone = document.getElementById("host-drop");
const input = document.getElementById("host-file");
const result = document.getElementById("host-result");

const accept = (event) => {
  if (![...(event.dataTransfer?.types ?? [])].includes("Files")) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "copy";
};
zone?.addEventListener("dragenter", accept);
zone?.addEventListener("dragover", accept);
zone?.addEventListener("drop", (event) => {
  event.preventDefault();
  const file = event.dataTransfer?.files[0];
  if (result) result.textContent = `zone: ${file ? file.name : "nothing"}`;
});
input?.addEventListener("change", () => {
  const file = input.files?.[0];
  if (result) result.textContent = `input: ${file ? file.name : "nothing"}`;
});
