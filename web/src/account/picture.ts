import { type Appearance, label, swatch } from "../avatar/appearance";

/** A look as a flat sign: enough to tell two apart, drawn from the catalogue's own colours and without the 3D figure. */

const SVG = "http://www.w3.org/2000/svg";
const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/** The look in words: what the picture shows, for whoever does not see it. */
export function words(look: Appearance): string {
  const wear = (thing: "top" | "bottom" | "shoes" | "hat" | "bag", colour: keyof Appearance) =>
    `${look[colour]} ${lower(label(thing, look[thing]))}`;
  const things = [
    wear("top", "topColour"),
    wear("bottom", "bottomColour"),
    wear("shoes", "shoeColour"),
    ...(look.hat === "none" ? [] : [wear("hat", "hatColour")]),
    ...(look.bag === "none" ? [] : [wear("bag", "bagColour")]),
  ].join(", ");
  return things.charAt(0).toUpperCase() + things.slice(1);
}

export function picture(look: Appearance): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 64 128");
  svg.setAttribute("aria-hidden", "true");
  const shape = (d: string, colour: string | undefined, line = false) => {
    const path = document.createElementNS(SVG, "path");
    path.setAttribute("d", d);
    path.setAttribute("fill", line ? "none" : (colour ?? "none"));
    if (line) {
      path.setAttribute("stroke", colour ?? "none");
      path.setAttribute("stroke-width", "1.4");
    }
    svg.append(path);
  };
  const skin = swatch("skin", look.skin);
  const hair = swatch("hairColour", look.hairColour);
  const top = swatch("topColour", look.topColour);
  const bottom = swatch("bottomColour", look.bottomColour);
  const shoes = swatch("shoeColour", look.shoeColour);
  const hat = swatch("hatColour", look.hatColour);

  if (look.bag !== "none")
    shape(
      look.bag === "rolltop" ? "M17 32h30v36h-30z" : "M20 33q12-5 24 0q5 4 5 34h-34q0-30 5-34z",
      swatch("bagColour", look.bagColour),
    );
  if (look.hair === "bob") shape("M20 7h24v24h-24z", hair);
  if (look.hair === "ponytail") shape("M41 6h7v26h-5z", hair);
  if (look.hair === "curls") shape("M18 10q0-9 14-9t14 9v14h-28z", hair);
  shape("M28 26h8v10h-8z", skin);
  shape("M22 9q0-4 10-4t10 4v11q0 9-10 9t-10-9z", skin);
  shape(
    look.hair === "buzz" ? "M22 11q0-7 10-7t10 7z" : "M21 14q0-12 11-12t11 12q-6-5-22 0z",
    hair,
  );
  if (look.glasses !== "none")
    shape(
      look.glasses === "round"
        ? "M24.500 17a3 3 0 1 0 6 0a3 3 0 1 0-6 0M33.500 17a3 3 0 1 0 6 0a3 3 0 1 0-6 0M30.500 17h3"
        : "M24 14.500h6.500v5h-6.500zM33.500 14.500h6.500v5h-6.500zM30.500 17h3",
      "#11191b",
      true,
    );
  if (look.hat === "beanie") shape("M21 13q-1-13 11-13t11 13z", hat);
  if (look.hat === "cap") shape("M21 11q0-10 11-10t11 10h7v3h-29z", hat);
  // Arms, in the sleeve's length.
  shape("M13 38h7v34h-7zM44 38h7v34h-7z", skin);
  shape(
    look.top === "tee" ? "M13 36h7v13h-7zM44 36h7v13h-7z" : "M13 36h7v31h-7zM44 36h7v31h-7z",
    top,
  );
  shape("M13 38q1-5 9-5h20q8 0 9 5v3h-7v29h-24v-29h-7z", top);
  shape("M22 68h9v46h-9zM33 68h9v46h-9z", skin);
  shape(
    look.bottom === "shorts" ? "M20 68h24v20h-11v-9h-2v9h-11z" : "M20 68h24v45h-11v-34h-2v34h-11z",
    bottom,
  );
  const ankle = look.shoes === "sneakers" ? 113 : 107;
  shape(`M19 ${ankle}h12v${122 - ankle}h-12zM33 ${ankle}h12v${122 - ankle}h-12z`, shoes);
  return svg;
}
