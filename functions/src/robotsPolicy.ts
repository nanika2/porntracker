import robotsParser from "robots-parser";

export function isPageAllowedByRobots(robotsUrl: string, pageUrl: string, robotsText: string): boolean {
  return robotsParser(robotsUrl, robotsText).isAllowed(pageUrl, "AfterlogMetadataImporter/1.0") !== false;
}
