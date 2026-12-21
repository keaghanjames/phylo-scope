import PhyloTreeViewer from "./phylo-tree-viewer.jsx";
import Studio from "./ui/Studio.jsx";

// phyloScope 2.0 figure studio; the 1.x viewer stays available at ?classic
export default function App() {
  const classic = typeof window !== "undefined" && new URLSearchParams(window.location.search).has("classic");
  return classic ? <PhyloTreeViewer /> : <Studio />;
}
