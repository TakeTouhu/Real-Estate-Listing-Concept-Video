/**
 * The composer's check of the deployment's disclosure images, alone (ADR-0237): the production worker's start check
 * imports it here, so it loads no other adapter's code.
 */
export { disclosureLayersAreReviewed } from "../managed-output/ffmpeg-composer";
