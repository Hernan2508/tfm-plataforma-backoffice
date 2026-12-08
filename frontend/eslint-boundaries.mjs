import path from "node:path";
const exceptions = new Set([
  "docs:auth/public",
  "profile:auth/public",
  // Reviewed profile feedback: revalidate its own inbox; no read/write API exports.
  "profile:notifications/public",
  "home:workspace/public",
]);
export const boundaries = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      forbidden:
        "Dependencia no permitida: {{from}} → {{to}}. Usa composición desde app o una interfaz pública autorizada.",
    },
  },
  create(context) {
    const filename = path.resolve(context.filename).replaceAll("\\", "/");
    const source = filename.split("/src/")[1];
    if (!source) return {};
    const check = (node) => {
      if (
        typeof node.source?.value !== "string" ||
        !node.source.value.startsWith(".")
      )
        return;
      const target = path
        .resolve(path.dirname(filename), node.source.value)
        .replaceAll("\\", "/")
        .split("/src/")[1]
        ?.replace(/\.(tsx?|jsx?|mjs)$/, "");
      if (!target) return;
      const [layer, feature] = source.split("/");
      const [targetLayer, targetFeature] = target.split("/");
      const forbidden =
        (layer === "shared" && ["features", "app"].includes(targetLayer)) ||
        (layer === "features" && targetLayer === "app") ||
        (layer === "features" &&
          targetLayer === "features" &&
          feature !== targetFeature &&
          !exceptions.has(feature + ":" + target.slice("features/".length)));
      if (forbidden)
        context.report({
          node,
          messageId: "forbidden",
          data: { from: source, to: target },
        });
    };
    return {
      ImportDeclaration: check,
      ExportNamedDeclaration: check,
      ExportAllDeclaration: check,
      ImportExpression: check,
    };
  },
};
