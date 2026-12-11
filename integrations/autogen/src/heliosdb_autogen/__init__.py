"""HeliosDB integration for Microsoft AutoGen multi-agent framework (v3.1.0)."""

from .client import HeliosDBClient, QueryResult, VectorSearchResult, encode_query_param
from .agents import HeliosDBAgent, DataAnalystAgent, RAGAgent, create_agent_team
from .tools import HeliosDBCodeKBTools, HeliosDBProxyTools, HeliosDBToolkit, HeliosDBTools
from .memory import AgentMemoryManager, ConversationMemory, SemanticMemory
from .retrievers import HeliosDBRetriever, HybridRetriever, MultiStoreRetriever
from .group_chat import ConversationCoordinator, HeliosDBGroupChatManager, PersistentGroupChat

__version__ = "3.1.0"
__all__ = [
    "HeliosDBClient",
    "QueryResult",
    "VectorSearchResult",
    "encode_query_param",
    "HeliosDBAgent",
    "DataAnalystAgent",
    "RAGAgent",
    "create_agent_team",
    "HeliosDBTools",
    "HeliosDBProxyTools",
    "HeliosDBCodeKBTools",
    "HeliosDBToolkit",
    "AgentMemoryManager",
    "ConversationMemory",
    "SemanticMemory",
    "HeliosDBRetriever",
    "HybridRetriever",
    "MultiStoreRetriever",
    "HeliosDBGroupChatManager",
    "PersistentGroupChat",
    "ConversationCoordinator",
]
