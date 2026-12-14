import { defineConfig, globalIgnores } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";

// The Obsidian community directory reviews plugins with this same plugin, so
// `npm run lint` is a local preview of its source-code scan. Run it from the
// repo root: manifest.json, package.json and LICENSE are checked too.
export default defineConfig([
	globalIgnores([
		"node_modules",
		"main.js",
		"eslint.config.mjs",
		"esbuild.config.mjs",
		"version-bump.mjs",
		"scripts",
	]),

	...obsidianmd.configs.recommended,

	{
		languageOptions: {
			parserOptions: {
				projectService: true,
				tsconfigRootDir: import.meta.dirname,
			},
		},
	},
]);
