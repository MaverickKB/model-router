const search = document.querySelector("#find");
const nav = document.querySelector("nav");
const topics = document.querySelectorAll("main section");
for (const section of topics) {
  const link = document.createElement("a");
  link.href = "#" + section.id;
  link.textContent = section.querySelector("h2").textContent;
  nav.append(link);
}
document.querySelector("aside").hidden = false;

function filterTopics() {
  const query = search.value.toLowerCase().trim();
  const words = query.split(/\s+/);
  let count = 0;
  for (const section of topics) {
    const text = section.textContent.toLowerCase();
    const matches = words.every((word) => text.includes(word));
    section.hidden = !matches;
    nav.querySelector('a[href="#' + section.id + '"]').hidden = !matches;
    if (matches) count++;
  }
  let message = "";
  if (query) message = count === 1 ? "1 topic" : count + " topics";
  if (!count)
    message = "No topics found. Try a shorter search or clear the box.";
  document.querySelector("#results").textContent = message;
}

function showTopic() {
  for (const link of nav.children) {
    if (link.hash === location.hash)
      link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  }
  const target = document.getElementById(location.hash.slice(1));
  if (target?.hidden) {
    search.value = "";
    filterTopics();
    target.scrollIntoView();
  }
}
search.addEventListener("input", filterTopics);
window.addEventListener("hashchange", showTopic);
filterTopics();
showTopic();
