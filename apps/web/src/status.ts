const status = document.querySelector("#status");
if (status) {
  fetch("/api/readyz").then(
    (response) => {
      status.textContent = response.ok ? "API ready" : "API unavailable";
    },
    () => {
      status.textContent = "API unavailable";
    },
  );
}
