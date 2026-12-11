import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validators = new WeakMap();
const namedValidators = new Map();

export function compileSchema(schema) {
  if (!validators.has(schema)) {
    const named = schema.$id && namedValidators.get(schema.$id);
    if (named) {
      if (named.source !== JSON.stringify(schema)) throw new Error(`Schema ID has conflicting definitions: ${schema.$id}`);
      validators.set(schema, named.validate);
    } else {
      const validate = ajv.compile(schema);
      validators.set(schema, validate);
      if (schema.$id) namedValidators.set(schema.$id, { source: JSON.stringify(schema), validate });
    }
  }
  return validators.get(schema);
}

export function assertAiOutput(schema, value) {
  const validate = compileSchema(schema);
  if (validate(value)) return value;
  const detail = validate.errors.slice(0, 3).map((error) => `${error.instancePath || "/"} ${error.message}`).join("；");
  const error = new Error(`AI 返回的数据不符合结构要求：${detail}`);
  error.status = 502;
  error.code = "AI_INVALID_OUTPUT";
  throw error;
}
