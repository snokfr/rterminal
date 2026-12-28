import "./styles.css";

const app = document.querySelector<HTMLDivElement>("#app");
if (app) {
  app.dataset.boot = "ready";
}
