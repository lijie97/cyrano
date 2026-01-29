import type {
  RealtimeAgentConfig,
  FunctionTool,
  FunctionHandler,
  ParameterDefinition,
  Voice,
} from './types';

/**
 * RealtimeAgent represents an AI agent with a name, instructions, and tools.
 * 
 * @example
 * ```typescript
 * const agent = new RealtimeAgent({
 *   name: "Assistant",
 *   instructions: "You are a helpful assistant.",
 *   voice: "alloy",
 * });
 * 
 * agent.addTool({
 *   name: "get_weather",
 *   description: "Get current weather for a location",
 *   parameters: {
 *     location: { type: "string", description: "City name" }
 *   },
 *   handler: async (location) => {
 *     return { temperature: 72, condition: "sunny" };
 *   }
 * });
 * ```
 */
export class RealtimeAgent {
  readonly name: string;
  readonly instructions: string;
  readonly voice: Voice;
  readonly model: string;
  readonly temperature: number;
  
  private _tools: Map<string, FunctionTool> = new Map();

  constructor(config: RealtimeAgentConfig) {
    this.name = config.name;
    this.instructions = config.instructions;
    this.voice = config.voice ?? 'alloy';
    this.model = config.model ?? 'gpt-realtime';
    this.temperature = config.temperature ?? 0.8;

    // Register initial tools
    if (config.tools) {
      for (const tool of config.tools) {
        this._tools.set(tool.name, tool);
      }
    }
  }

  /**
   * Get all registered tools
   */
  get tools(): FunctionTool[] {
    return Array.from(this._tools.values());
  }

  /**
   * Add a function tool to the agent
   */
  addTool(config: {
    name: string;
    description: string;
    parameters?: Record<string, ParameterDefinition>;
    handler: FunctionHandler;
  }): this {
    const tool: FunctionTool = {
      type: 'function',
      name: config.name,
      description: config.description,
      parameters: {
        type: 'object',
        properties: config.parameters ?? {},
        required: config.parameters 
          ? Object.keys(config.parameters)
          : undefined,
      },
      handler: config.handler,
    };

    this._tools.set(config.name, tool);
    return this;
  }

  /**
   * Remove a tool by name
   */
  removeTool(name: string): boolean {
    return this._tools.delete(name);
  }

  /**
   * Get a tool by name
   */
  getTool(name: string): FunctionTool | undefined {
    return this._tools.get(name);
  }

  /**
   * Check if a tool exists
   */
  hasTool(name: string): boolean {
    return this._tools.has(name);
  }

  /**
   * Execute a tool by name with given arguments
   */
  async executeTool(name: string, args: Record<string, any>): Promise<any> {
    const tool = this._tools.get(name);
    if (!tool) {
      throw new Error(`Tool "${name}" not found`);
    }
    if (!tool.handler) {
      throw new Error(`Tool "${name}" has no handler`);
    }

    // Extract arguments in order based on parameter definitions
    const paramNames = Object.keys(tool.parameters.properties);
    const orderedArgs = paramNames.map(name => args[name]);

    return await tool.handler(...orderedArgs);
  }

  /**
   * Get tools in OpenAI API format
   */
  getToolsForAPI(): Array<{
    type: 'function';
    name: string;
    description: string;
    parameters: {
      type: 'object';
      properties: Record<string, any>;
      required?: string[];
    };
  }> {
    return this.tools.map(tool => ({
      type: tool.type,
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    }));
  }
}
