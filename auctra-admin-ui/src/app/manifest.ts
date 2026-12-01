import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Auctra Admin",
    short_name: "Auctra",
    description: "Auctra's internal administration console.",
    start_url: "/admin",
    scope: "/",
    display: "standalone",
    background_color: "#0b3a40",
    theme_color: "#0b3a40",
    icons: [
      {
        src: "/icon",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icon",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
