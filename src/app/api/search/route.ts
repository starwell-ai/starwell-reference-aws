import { NextRequest, NextResponse } from 'next/server';
import { createServiceSupabaseClient } from '../../../lib/supabase';
import OpenAI from 'openai';

const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

export async function POST(request: NextRequest) {
  try {
    const supabase = createServiceSupabaseClient();
    
    // Get the authorization header
    const authHeader = request.headers.get('authorization');
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    
    const token = authHeader.substring(7);
    
    // Verify the token and get user
    const { data: { user }, error: authError } = await supabase.auth.getUser(token);
    
    if (authError || !user) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }

    const { query, filters = {} } = await request.json();
    
    if (!query || typeof query !== 'string') {
      return NextResponse.json({ error: 'Query is required' }, { status: 400 });
    }

    console.log('🔍 Processing search query:', query);

    // Get user's tenant_id
    const { data: userData } = await supabase
      .from('users')
      .select('tenant_id')
      .eq('id', user.id)
      .single();

    if (!userData?.tenant_id) {
      return NextResponse.json({ error: 'User not associated with tenant' }, { status: 400 });
    }

    // Generate embedding for the query
    const queryEmbedding = await generateEmbedding(query);
    console.log('✅ Generated query embedding');

    // Perform vector similarity search
    const { data: searchResults, error: searchError } = await supabase.rpc('match_documents', {
      query_embedding: queryEmbedding,
      match_threshold: 0.7, // Adjust this threshold as needed
      match_count: 10,
      filter_tenant_id: userData.tenant_id
    });

    if (searchError) {
      console.error('❌ Search error:', searchError);
      return NextResponse.json({ error: 'Search failed' }, { status: 500 });
    }

    console.log('✅ Found', searchResults?.length || 0, 'search results');

    // Get full story details for the results
    const storyIds = [...new Set(searchResults?.map(result => result.story_id) || [])];
    
    let stories = [];
    if (storyIds.length > 0) {
      const { data: storiesData, error: storiesError } = await supabase
        .from('stories')
        .select(`
          id,
          title,
          content,
          file_path,
          file_type,
          created_at,
          citations (
            topic,
            geography,
            date_range,
            impact_metrics
          )
        `)
        .in('id', storyIds)
        .eq('tenant_id', userData.tenant_id);

      if (storiesError) {
        console.error('❌ Stories fetch error:', storiesError);
      } else {
        stories = storiesData || [];
      }
    }

    // Combine search results with story details
    const enrichedResults = searchResults?.map(result => {
      const story = stories.find(s => s.id === result.story_id);
      return {
        id: result.id,
        story_id: result.story_id,
        chunk_text: result.chunk_text,
        similarity: result.similarity,
        story: story ? {
          title: story.title,
          file_path: story.file_path,
          file_type: story.file_type,
          created_at: story.created_at,
          citation: story.citations?.[0] || null
        } : null
      };
    }) || [];

    // Sort by similarity score
    enrichedResults.sort((a, b) => b.similarity - a.similarity);

    // Log search event for analytics
    try {
      await supabase
        .from('analytics_events')
        .insert({
          event_type: 'search',
          user_id: user.id,
          tenant_id: userData.tenant_id,
          metadata: {
            query,
            results_count: enrichedResults.length,
            filters
          }
        });
    } catch (analyticsError) {
      console.error('⚠️ Analytics logging failed:', analyticsError);
      // Don't fail the search for analytics errors
    }

    console.log('✅ Search completed successfully');

    return NextResponse.json({
      success: true,
      results: enrichedResults,
      totalResults: enrichedResults.length,
      query
    });

  } catch (error) {
    console.error('❌ Search API error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// Helper function to generate embeddings
async function generateEmbedding(text: string): Promise<number[]> {
  const response = await openai.embeddings.create({
    model: 'text-embedding-3-small',
    input: text,
    encoding_format: 'float',
  });

  return response.data[0].embedding;
}
