import type { Manifest, Source } from "../src/contracts.ts";

/** What a visitor reads for each source id the manifest can list: what it gave the campus. */
const SOURCES: Readonly<Record<string, string>> = {
  osm: "Paths, buildings and entrances",
  hrdem_trca_gta_2023: "Ground heights: HRDEM lidar, TRCA and GTA 2023",
  toronto_orthophoto: "Ground details: City orthophoto 2025, around CITE",
  toronto_orthophoto_campus: "Ground colours: City orthophoto 2025, whole campus",
  toronto_parking: "Parking lots",
  toronto_sidewalks: "Sidewalks",
  toronto_street_assets: "Light poles, street trees and street furniture",
  toronto_trees: "Tree positions",
};

/** The notice and links each licence asks for, by how the manifest's licence text starts. */
const LICENCES = [
  {
    starts: "ODbL 1.0",
    notice:
      '<a href="https://www.openstreetmap.org/copyright" rel="noreferrer">© OpenStreetMap contributors</a>, under the <a href="https://opendatacommons.org/licenses/odbl/1-0/" rel="noreferrer">Open Database License (ODbL) 1.0</a>',
  },
  {
    starts: "OGL-Canada",
    notice:
      'Contains information licensed under the <a href="https://open.canada.ca/en/open-government-licence-canada" rel="noreferrer">Open Government Licence – Canada</a> (Natural Resources Canada)',
  },
  {
    starts: "OGL-Toronto",
    notice:
      'Contains information licensed under the <a href="https://open.toronto.ca/open-data-license/" rel="noreferrer">Open Government Licence – Toronto</a>',
  },
] as const;

function credit({ id, licence }: Source): string {
  const name = SOURCES[id];
  const terms = LICENCES.find(({ starts }) => licence.startsWith(starts));
  if (name === undefined || terms === undefined)
    throw new Error(`source ${id} (${licence}) has no public credit: add it to release/credits.ts`);
  return `<li data-source="${id}"><strong>${name}</strong><br />${terms.notice}</li>`;
}

/** The public page's list of campus data: one item for each source the shipped manifest lists. */
export const credits = ({ sources }: Pick<Manifest, "sources">): string =>
  sources.map(credit).join("\n");
